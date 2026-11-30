"""Disposable local adapter for the installed Rumik-Lite experiment."""
import contextlib
import json
import os
from pathlib import Path
import sys
import threading


def exit_when_disconnected():
    if os.name == "nt":
        # Blocking CRT reads can hold the stdin lock while NumPy loads.
        import ctypes
        import msvcrt
        import time

        peek = ctypes.WinDLL("kernel32", use_last_error=True).PeekNamedPipe
        peek.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32,
                         ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
        handle = msvcrt.get_osfhandle(sys.stdin.fileno())
        while peek(handle, None, 0, None, None, None):
            time.sleep(0.1)
    else:
        sys.stdin.buffer.read(1)
    os._exit(1)


def main():
    os.environ["OPENBLAS_NUM_THREADS"] = "1"
    os.environ["OMP_NUM_THREADS"] = "2"
    lite = Path(sys.argv[1]).resolve()
    sys.path[:0] = [str(lite), str(lite.parent / "rumik-phase1")]
    line = sys.stdin.buffer.readline(8192)
    request = json.loads(line)
    threading.Thread(target=exit_when_disconnected, daemon=True).start()
    text = request["text"].strip().translate(str.maketrans({"<": "＜", ">": "＞"}))
    description = f'{request["emotion"]}, {request["accent"]} accent, {request["pace"]} pace'
    output = sys.stdout.buffer
    with contextlib.redirect_stdout(sys.stderr):
        from rumik import Rumik
        from optimize import expanded_scales, generator, use_generator
        import io
        import torch

        torch.set_num_threads(2)
        audio = io.BytesIO()
        audio.name = "reply.wav"
        engine = Rumik()
        with expanded_scales(engine.model, True):
            run, _ = generator(engine.model, "graph-exact")
            with use_generator(engine.model, run):
                metrics = engine.synthesize(text, description, audio, cap=1024)
        if metrics["capped"]:
            raise RuntimeError("Rumik reached its token cap before finishing the reply.")
    output.write(audio.getvalue())
    output.flush()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        import traceback
        traceback.print_exc()
        sys.stderr.flush()
        os._exit(1)
    os._exit(0)
