"""
Build 291: Kokoro v1.0 (82M, Apache-2.0) as Pandesh's CPU speech engine.

One long-lived process: the model loads once, then each request is one JSON line on stdin and one JSON line on stdout.
Runs on the processor only (onnxruntime CPU), so speech never competes with the language model for the graphics card.

  in : {"id": 1, "text": "...", "voice": "bm_lewis" | "bm_lewis:0.6,bm_george:0.4", "speed": 1.0, "out": "C:/.../x.wav"}
  out: {"id": 1, "ok": true, "ms": 812, "seconds": 3.4}  or  {"id": 1, "ok": false, "error": "..."}

Started by apps/desktop/src/host/kokoroTts.ts with: <python> -I kokoro-worker.py <model.onnx> <voices.bin> <threads>
"""
import json
import os
import sys
import time


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main():
    model_path, voices_path = sys.argv[1], sys.argv[2]
    threads = int(sys.argv[3]) if len(sys.argv) > 3 else 4
    try:
        import numpy as np
        import onnxruntime as ort
        import soundfile as sf
        import kokoro_onnx
    except Exception as exc:  # the Python environment lacks a package: say which, then stop
        emit({"ready": False, "error": f"missing Python package: {exc}"})
        return 2
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads
    opts.inter_op_num_threads = 1
    session = ort.InferenceSession(model_path, sess_options=opts, providers=["CPUExecutionProvider"])
    model = kokoro_onnx.Kokoro.from_session(session, voices_path)
    voices = sorted(model.get_voices())
    styles = {}

    def style(spec):
        # "bm_lewis" or a blend "bm_lewis:0.6,bm_george:0.4" (weights are normalised).
        if spec in styles:
            return styles[spec]
        parts = [p.split(":") for p in spec.split(",") if p.strip()]
        if len(parts) == 1 and len(parts[0]) == 1:
            value = parts[0][0].strip()
            if value not in voices:
                raise ValueError(f"unknown Kokoro voice {value}")
            styles[spec] = value
            return value
        total = 0.0
        mix = None
        for p in parts:
            name, weight = p[0].strip(), float(p[1]) if len(p) > 1 else 1.0
            if name not in voices:
                raise ValueError(f"unknown Kokoro voice {name}")
            s = model.get_voice_style(name) * weight
            mix = s if mix is None else mix + s
            total += weight
        styles[spec] = (mix / total).astype(np.float32)
        return styles[spec]

    # Warm the graph once so the first real sentence is not the slow one.
    model.create("Ready.", voice="bm_lewis" if "bm_lewis" in voices else voices[0], speed=1.0, lang="en-gb")
    emit({"ready": True, "voices": voices, "pid": os.getpid()})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = {}
        try:
            req = json.loads(line)
            spec = str(req.get("voice") or "bm_lewis")
            first = spec.split(",")[0].split(":")[0]
            lang = "en-gb" if first.startswith(("bm_", "bf_")) else "en-us"
            started = time.perf_counter()
            audio, sr = model.create(str(req["text"]), voice=style(spec), speed=float(req.get("speed") or 1.0), lang=lang)
            sf.write(req["out"], audio, sr, subtype="PCM_16")
            emit({"id": req.get("id"), "ok": True, "ms": round((time.perf_counter() - started) * 1000), "seconds": round(len(audio) / sr, 3)})
        except Exception as exc:
            emit({"id": req.get("id"), "ok": False, "error": str(exc)[:300]})
    return 0


if __name__ == "__main__":
    sys.exit(main())
