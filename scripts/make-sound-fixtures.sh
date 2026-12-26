#!/usr/bin/env bash
# Tiny test files for src/transcribe's decoding: two clicks at 1.000 s and 3.000 s in every format ffmpeg can write.
# Needs ffmpeg. usage: scripts/make-sound-fixtures.sh <output dir>
set -euo pipefail
out=${1:?output directory}
mkdir -p "$out"
cd "$out"
# 2 ms Hann-windowed 4 kHz bursts centred on the click times, both channels
click="0.8*sin(2*PI*4000*t)*(between(t,0.999,1.001)*(0.5+0.5*cos(PI*(t-1)/0.001))+between(t,2.999,3.001)*(0.5+0.5*cos(PI*(t-3)/0.001)))"
ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }
ff -f lavfi -i "aevalsrc=exprs='$click|$click':s=44100:d=4" -c:a pcm_s16le click.wav
ff -i click.wav -ar 48000 -c:a pcm_f32le click48.wav
ff -i click.wav -c:a libmp3lame -b:a 128k click.mp3
ff -i click.wav -ar 48000 -c:a libmp3lame -q:a 4 click48.mp3
ff -i click.wav -c:a libmp3lame -b:a 128k -write_xing 0 noxing.mp3
ff -i click.wav -c:a aac -b:a 160k click.m4a
ff -i click.wav -c:a aac_at -b:a 160k apple.m4a
ff -i click.wav -c:a alac alac.m4a
ff -i click.wav -c:a aac -b:a 160k -f adts click.aac
ff -i click.wav -c:a vorbis -strict -2 click.ogg
cp click.ogg click.oga
ff -i click.wav -c:a libopus click.opus
ff -i click.wav -c:a flac click.flac
ff -i click.wav -c:a libopus -f webm click.weba
ff -i click.wav -c:a pcm_s16be click.aiff
cp click.aiff click.aif
ff -i click.wav -c:a pcm_s16le -f aiff click.aifc
ff -i click.wav -c:a pcm_s24be click24.aiff
ff -i click.wav -c:a pcm_s16le click.caf
if command -v afconvert >/dev/null; then afconvert -f caff -d aac click.wav aac.caf; fi # ffmpeg cannot write AAC into CAF
ff -i click.wav -c:a wmav2 click.wma
video=(-f lavfi -i "color=c=black:s=64x48:r=30:d=4")
ff "${video[@]}" -i click.wav -c:v libx264 -c:a aac click.mp4
cp click.mp4 click.m4v
ff "${video[@]}" -i click.wav -c:v libx264 -c:a aac click.mov
ff "${video[@]}" -i click.wav -c:v libx264 -c:a pcm_s16le pcm.mov
ff "${video[@]}" -i click.wav -c:v libvpx-vp9 -c:a libopus click.webm
ff "${video[@]}" -i click.wav -c:v libvpx -c:a vorbis -strict -2 vorbis.webm
ff "${video[@]}" -i click.wav -c:v libx264 -c:a aac click.mkv
ff "${video[@]}" -i click.wav -c:v libx264 -c:a aac click.ts
ff "${video[@]}" -i click.wav -c:v libx264 -c:a aac -f mpegts -mpegts_m2ts_mode 1 click.mts
cp click.mts click.m2ts
ff "${video[@]}" -i click.wav -c:v libx264 -c:a ac3 -f mpegts -mpegts_m2ts_mode 1 ac3.mts # what AVCHD cameras record
ff "${video[@]}" -i click.wav -c:v libx264 -c:a aac -f 3gp click.3gp
ff "${video[@]}" -i click.wav -c:v mpeg4 -c:a libmp3lame click.avi
# AMR-NB: no encoder in ffmpeg; 50 silent frames of mode 7, to see whether a browser opens the container
{ printf '#!AMR\n'; for _ in $(seq 50); do printf '\x3c'; head -c 31 /dev/zero; done; } > silence.amr
# sound starting 0.5 s after the picture: the clicks belong at 1.5 and 3.5 s
ff "${video[@]}" -itsoffset 0.5 -i click.wav -c:v libx264 -c:a aac late.mp4
ff "${video[@]}" -itsoffset 0.5 -i click.wav -c:v libvpx-vp9 -c:a libopus late.webm
# the second track is the default one; the first holds no clicks
ff "${video[@]}" -f lavfi -i "sine=f=300:d=4" -i click.wav -map 0 -map 1 -map 2 -c:v libx264 -c:a aac -disposition:a:0 0 -disposition:a:1 default twotracks.mp4
ff "${video[@]}" -c:v libx264 noaudio.mp4
ff -f lavfi -i "anullsrc=r=44100:cl=stereo" -t 2 silent.wav
ff -i click.wav -c:a aac -encryption_scheme cenc-aes-ctr -encryption_key 76a6c65c5ea762046bd749a2e632ccbb -encryption_kid a7e61c373e219033c21091fa607bf3b8 drm.mp4
# the same bytes under a wrong name
cp click.mp3 mp3-named.wav
cp click.mp4 mp4-named.mp3
