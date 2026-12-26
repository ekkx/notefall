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


def publish(path, stem, suffix, out):
    data = path.read_bytes()
    name = f"{stem}-{hashlib.sha256(data).hexdigest()[:10]}{suffix}"
    (out / name).write_bytes(data)
    print(f"{name}\t{len(data)}")


def main():
    source, ort, out = (Path(a) for a in sys.argv[1:4])
    out.mkdir(parents=True, exist_ok=True)
    for stem in ("transkun", "transkun-heads"):
        tmp = out / f"{stem}.tmp"
        onnx.save(halve(onnx.load(source / f"{stem}.onnx")), tmp)
        publish(tmp, stem, ".onnx", out)
        tmp.unlink()
    publish(ort / "ort-wasm-simd-threaded.asyncify.wasm", "ort-wasm", ".wasm", out)


if __name__ == "__main__":
    main()
