#!/usr/bin/env python3
"""Prepares the audio-to-MIDI files for the sample CDN (src/transcribe/model.ts).

usage: prepare-transcribe.py <source dir> <onnxruntime-web dist dir> <output dir>

<source dir> holds transkun.onnx and transkun-heads.onnx (huggingface.co/TuesdayCrowd/transkun-onnx, MIT).
Writes each file under a content-hashed name. The networks' weights are stored as float16 behind a Cast back to
float32, so the download halves while every operation still runs in float32. Needs `onnx` and `numpy`.
"""
import hashlib
import shutil
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

MIN_ELEMENTS = 1024


def halve(model):
    casts = []
    for index, init in enumerate(model.graph.initializer):
        if init.data_type != TensorProto.FLOAT:
            continue
        values = numpy_helper.to_array(init)
        if values.size < MIN_ELEMENTS or np.abs(values).max() > 6e4:
            continue
        half = numpy_helper.from_array(values.astype(np.float16), init.name + "_f16")
        casts.append(helper.make_node("Cast", [half.name], [init.name], to=TensorProto.FLOAT, name=init.name + "_cast"))
        model.graph.initializer[index].CopyFrom(half)
    nodes = list(model.graph.node)
    del model.graph.node[:]
    model.graph.node.extend(casts + nodes)
    return model


def split_scorer(model):
    """The export's one graph -> the backbone (featuresBatch -> ctx) and a scorer for any number of tracks
    (ctx [1, K, T, 256] -> S [T, T, K]). A track's scores depend on its own ctx alone, so running the scorer a few
    tracks at a time gives the same numbers while the 90 tracks' matrices never exist at once."""
    g = model.graph
    producer = {o: n for n in g.node for o in n.output}
    squeeze = producer["ctx"]
    ctx = squeeze.input[0]  # [1, 90, T, 256]
    matmul = next(n for n in g.node if n.op_type == "MatMul" and n.input[0] == ctx)
    add = next(n for n in g.node if n.op_type == "Add" and matmul.output[0] in n.input)
    init = {i.name: i for i in g.initializer}
    weight = numpy_helper.to_array(init[matmul.input[1]])
    bias = numpy_helper.to_array(init[add.input[1]])
    size = weight.shape[0]
    assert weight.shape == (size, 2 * size + 1) and bias.shape == (2 * size + 1,)

    needed = {"ctx"}
    keep = []
    for node in reversed(g.node):
        if any(o in needed for o in node.output):
            keep.append(node)
            needed.update(node.input)
    keep.reverse()
    inits = [i for i in g.initializer if i.name in needed]
    ctx_out = next(o for o in g.output if o.name == "ctx")
    backbone = helper.make_model(helper.make_graph(keep, "backbone", list(g.input), [ctx_out], inits), opset_imports=model.opset_import)
    backbone.ir_version = model.ir_version

    def const(name, value):
        return numpy_helper.from_array(value, name)

    node = helper.make_node
    nodes = [
        node("MatMul", ["ctx", "weight"], ["product"]),
        node("Add", ["product", "bias"], ["hidden"]),
        node("Split", ["hidden", "sizes"], ["q", "k", "d"], axis=3),
        node("Div", ["q", "scale"], ["scaled"]),
        node("Einsum", ["scaled", "k"], ["inner"], equation="iped,ipbd->ipeb"),
        node("Shape", ["ctx"], ["shape"]),
        node("Gather", ["shape", "two"], ["T"]),
        node("Range", ["zero", "T", "one"], ["r"]),
        node("Unsqueeze", ["r", "axis1"], ["end"]),
        node("Unsqueeze", ["r", "axis0"], ["begin"]),
        node("Sub", ["end", "begin"], ["difference"]),
        node("Abs", ["difference"], ["length"]),
        node("Cast", ["length"], ["lengthf"], to=TensorProto.FLOAT),
        node("Mul", ["inner", "lengthf"], ["pairs"]),
        node("Equal", ["end", "begin"], ["eye"]),
        node("Where", ["eye", "d", "nothing"], ["diagonal"]),
        node("Add", ["pairs", "diagonal"], ["sum"]),
        node("Transpose", ["sum"], ["moved"], perm=[2, 3, 0, 1]),
        node("Reshape", ["moved", "flat"], ["S"]),
    ]
    constants = [
        const("weight", weight), const("bias", bias), const("sizes", np.array([size, size, 1], np.int64)),
        const("scale", np.array(np.sqrt(size), np.float32)), const("zero", np.array(0, np.int64)), const("one", np.array(1, np.int64)),
        const("two", np.array(2, np.int64)), const("axis0", np.array([0], np.int64)), const("axis1", np.array([1], np.int64)),
        const("nothing", np.array(0, np.float32)), const("flat", np.array([0, 0, -1], np.int64)),
    ]
    scorer = helper.make_model(
        helper.make_graph(
            nodes, "scorer",
            [helper.make_tensor_value_info("ctx", TensorProto.FLOAT, [1, "K", "T", size])],
            [helper.make_tensor_value_info("S", TensorProto.FLOAT, ["T", "T", "K"])],
            constants,
        ),
        opset_imports=model.opset_import,
    )
    scorer.ir_version = model.ir_version
    for m in (backbone, scorer):
        onnx.checker.check_model(m)
    return backbone, scorer


def publish(path, stem, suffix, out):
    data = path.read_bytes()
    name = f"{stem}-{hashlib.sha256(data).hexdigest()[:10]}{suffix}"
    (out / name).write_bytes(data)
    print(f"{name}\t{len(data)}")


def main():
    source, ort, out = (Path(a) for a in sys.argv[1:4])
    out.mkdir(parents=True, exist_ok=True)
    backbone, scorer = split_scorer(onnx.load(source / "transkun.onnx"))
    models = {"transkun-backbone": backbone, "transkun-scorer": scorer, "transkun-heads": onnx.load(source / "transkun-heads.onnx")}
    for stem, model in models.items():
        tmp = out / f"{stem}.tmp"
        onnx.save(halve(model), tmp)
        publish(tmp, stem, ".onnx", out)
        tmp.unlink()
    publish(ort / "ort-wasm-simd-threaded.asyncify.wasm", "ort-wasm", ".wasm", out)


if __name__ == "__main__":
    main()
