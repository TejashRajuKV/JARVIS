"""Download the public inputs for JARVIS's offline training experiments."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import time

import requests


HF = "https://huggingface.co"
PARQUET = HF + "/api/datasets"
SLURP = "https://raw.githubusercontent.com/pswietojanski/slurp/master/dataset/slurp/"
PERSONACHAT = HF + "/datasets/bavard/personachat_truecased/resolve/main/personachat_truecased_full_"
WHISPER = HF + "/openai/whisper-tiny.en/resolve/main/"
FILES = {
    "massive.tgz": "https://amazon-massive-nlu-dataset.s3.amazonaws.com/amazon-massive-dataset-1.1.tar.gz",
    "speech-train.tgz": "https://storage.googleapis.com/download.tensorflow.org/data/speech_commands_v0.02.tar.gz",
    "librispeech-dev.tgz": "https://www.openslr.org/resources/12/dev-clean.tar.gz",
    "librispeech-train.parquet": f"{PARQUET}/openslr/librispeech_asr/parquet/clean/train.100/0.parquet",
    **{f"slurp-{split}.jsonl": f"{SLURP}{split}.jsonl" for split in ("train", "test")},
    **{f"persona-{split}.json": f"{PERSONACHAT}{split}.json" for split in ("train", "valid")},
    **{f"minds-{i}.parquet": f"{PARQUET}/PolyAI/minds14/parquet/all/train/{i}.parquet" for i in range(2)},
    **{f"tools-{i}.parquet": f"{PARQUET}/RVtech/Audio2Tool/parquet/{name}/test/0.parquet"
       for i, name in enumerate(("tier1_direct", "tier2_parametric"), 1)},
    **{f"whisper-{name}": f"{WHISPER}{name}" for name in (
        "config.json", "generation_config.json", "preprocessor_config.json", "model.safetensors",
        "tokenizer.json", "tokenizer_config.json", "vocab.json", "merges.txt", "normalizer.json",
        "special_tokens_map.json", "added_tokens.json",
    )},
}


def download(directory, name, url):
    target = directory / name
    if target.is_file():
        return
    partial = target.with_suffix(target.suffix + ".partial")
    for attempt in range(3):
        try:
            with requests.get(url, timeout=(15, 60), stream=True) as response:
                response.raise_for_status()
                with partial.open("wb") as out:
                    for chunk in response.iter_content(1024 * 1024):
                        out.write(chunk)
                size = partial.stat().st_size
                length = response.headers.get("Content-Length")
                if size == 0 or (length and not response.headers.get("Content-Encoding") and size != int(length)):
                    raise IOError("download size does not match the response")
            partial.replace(target)
            print(f"{name} ({size:,} bytes)", flush=True)
            return
        except (IOError, requests.RequestException) as error:
            if attempt == 2:
                raise RuntimeError(f"Download failed for {name}") from error
            time.sleep(2 ** attempt)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    args.directory.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = [pool.submit(download, args.directory, name, url) for name, url in FILES.items()]
        for job in jobs:
            job.result()
