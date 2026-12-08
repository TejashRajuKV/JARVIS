"""Offline CPU training for Speech Commands, MINDS-14, and LibriSpeech."""
import argparse
from collections import Counter
from hashlib import sha256
import io
import json
from pathlib import Path, PurePosixPath
import tarfile

import joblib
import numpy as np
from scipy import fft, signal
from sklearn.metrics import accuracy_score, f1_score
from sklearn.model_selection import train_test_split
from sklearn.neural_network import MLPClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
import soundfile


SEED = 412
RATE = 16_000
WINDOW = np.hanning(400).astype(np.float32)
MEL_POINTS = np.linspace(0, 2595 * np.log10(1 + RATE / 1400), 42)
MEL_HZ = 700 * (10 ** (MEL_POINTS / 2595) - 1)
FREQUENCIES = np.fft.rfftfreq(512, 1 / RATE)
MEL = np.maximum(0, np.minimum(
    (FREQUENCIES - MEL_HZ[:-2, None]) / np.diff(MEL_HZ)[:-1, None],
    (MEL_HZ[2:, None] - FREQUENCIES) / np.diff(MEL_HZ)[1:, None],
)).astype(np.float32)


def decode(content):
    samples, sample_rate = soundfile.read(io.BytesIO(content), dtype="float32", always_2d=True)
    samples = samples.mean(axis=1)
    if sample_rate != RATE:
        from math import gcd
        divisor = gcd(sample_rate, RATE)
        samples = signal.resample_poly(samples, RATE // divisor, sample_rate // divisor)
    return samples


def acoustic_features(samples, bins):
    samples = np.pad(samples, (160, max(160, bins * 160 + 400 - len(samples))))
    frames = np.lib.stride_tricks.sliding_window_view(samples, 400)[::160]
    power = np.abs(fft.rfft(frames * WINDOW, 512, axis=-1)) ** 2
    energy = np.log(np.maximum(power @ MEL.T, 1e-8))
    cepstra = fft.dct(energy, type=2, norm="ortho", axis=-1)[:, :20]
    return np.concatenate([feature for chunk in np.array_split(cepstra, bins)
                           for feature in (chunk.mean(axis=0), chunk.std(axis=0))])


def audio_model(train_x, train_y, test_x, test_y, out, name, bins):
    model = make_pipeline(StandardScaler(), MLPClassifier(
        hidden_layer_sizes=(128, 64), batch_size=96, max_iter=32,
        early_stopping=False, random_state=SEED,
    ))
    model.fit(train_x, train_y)
    predicted = model.predict(test_x)
    joblib.dump({"model": model, "time_bins": bins, "sampling_rate": RATE}, out / f"{name}.joblib")
    return model, predicted, {
        "training_examples": len(train_y), "test_examples": len(test_y),
        "test_accuracy": accuracy_score(test_y, predicted),
        "test_macro_f1": f1_score(test_y, predicted, average="macro", zero_division=0),
        "classes": len(model[-1].classes_),
    }


def report(out, name, metrics):
    (out / f"{name}.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
    print(name, json.dumps(metrics), flush=True)


def speech_commands(data, out):
    bins = 10
    train_x, train_y, test_x, test_y = [], [], [], []
    seen = Counter()
    split_names = {}
    with tarfile.open(data / "speech-train.tgz", "r|gz") as archive:
        for member in archive:
            name = PurePosixPath(member.name).as_posix()
            if name in {"testing_list.txt", "validation_list.txt"}:
                entries = archive.extractfile(member).read().decode().splitlines()
                split_names[name] = {PurePosixPath(entry).as_posix() for entry in entries}
                if len(split_names) == 2:
                    break
    test_names = split_names["testing_list.txt"]
    validation_names = split_names["validation_list.txt"]
    with tarfile.open(data / "speech-train.tgz", "r|gz") as archive:
        for member in archive:
            path = PurePosixPath(member.name)
            if len(path.parts) != 2 or path.suffix != ".wav" or path.parent.name.startswith("_"):
                continue
            key = path.as_posix()
            if key in validation_names:
                continue
            label = path.parent.name
            is_test = key in test_names
            if not is_test and seen[label] >= 500:
                continue
            samples = decode(archive.extractfile(member).read())
            features = acoustic_features(samples[:RATE], bins)
            if is_test:
                test_x.append(features)
                test_y.append(label)
            else:
                train_x.append(features)
                train_y.append(label)
                seen[label] += 1
    print(f"speech-commands: extracted {len(train_y)} train and {len(test_y)} test clips", flush=True)
    _, _, metrics = audio_model(train_x, train_y, test_x, test_y, out, "speech-commands", bins)
    report(out, "speech-commands", {**metrics, "test_split": "official speaker-separated test list",
                                    "wake_phrase": "no Hey JARVIS positive examples"})


def minds14(data, out):
    import pyarrow.parquet as pq

    bins = 5
    features, intents, locales = [], [], []
    seen = set()
    for shard in sorted(data.glob("minds-*.parquet")):
        for batch in pq.ParquetFile(shard).iter_batches(32, columns=["audio", "intent_class", "lang_id"]):
            for row in batch.to_pylist():
                content = row["audio"]["bytes"]
                digest = sha256(content).digest()
                if digest in seen:
                    continue
                seen.add(digest)
                audio = decode(content)[:RATE * 20]
                features.append(acoustic_features(audio, bins))
                intents.append(row["intent_class"])
                locales.append(row["lang_id"])
    if not features:
        raise ValueError("No MINDS-14 parquet audio was found")
    intents, locales, features = np.asarray(intents), np.asarray(locales), np.asarray(features)
    strata = locales * (int(intents.max()) + 1) + intents
    sizes = Counter(strata)
    eligible = [i for i, key in enumerate(strata) if sizes[key] >= 5]
    uncommon = [i for i, key in enumerate(strata) if sizes[key] < 5]
    train, test = train_test_split(eligible, test_size=.23, random_state=SEED, stratify=strata[eligible])
    train.extend(uncommon)
    test_x, test_y = features[test], intents[test]
    print(f"minds14: extracted {len(train)} train and {len(test)} test clips", flush=True)
    _, predicted, metrics = audio_model(features[train], intents[train], test_x, test_y, out, "minds14", bins)
    by_locale = {str(locale): accuracy_score(test_y[locales[test] == locale],
                                            predicted[locales[test] == locale])
                 for locale in np.unique(locales[test])}
    report(out, "minds14", {**metrics, "accuracy_by_language_id": by_locale,
                           "test_split": "deduplicated audio, stratified by language and intent; speaker IDs unavailable"})


def read_librispeech(data):
    import pyarrow.parquet as pq

    training = []
    for batch in pq.ParquetFile(data / "librispeech-train.parquet").iter_batches(
            32, columns=["audio", "text", "speaker_id"]):
        for row in batch.to_pylist():
            wave = decode(row["audio"]["bytes"])
            if RATE * 2 <= len(wave) <= RATE * 9:
                training.append((wave, row["text"]))
        if len(training) >= 128:
            break
    selected, transcripts = {}, {}
    with tarfile.open(data / "librispeech-dev.tgz", "r|gz") as archive:
        for member in archive:
            if not member.isfile():
                continue
            path = PurePosixPath(member.name)
            if path.name.endswith(".trans.txt"):
                for line in archive.extractfile(member).read().decode().splitlines():
                    utterance, transcript = line.split(" ", 1)
                    transcripts[utterance] = transcript
            elif path.suffix == ".flac" and sha256(path.stem.encode()).digest()[0] < 10:
                wave = decode(archive.extractfile(member).read())
                if RATE * 2 <= len(wave) <= RATE * 9:
                    selected[path.stem] = wave
    test = [(selected[key], transcripts[key]) for key in sorted(selected, key=lambda key: sha256(key.encode()).digest())[:48]]
    return training[:128], test


def word_errors(reference, hypothesis):
    first, second = reference.split(), hypothesis.split()
    previous = list(range(len(second) + 1))
    for i, word in enumerate(first, 1):
        row = [i]
        for j, other in enumerate(second, 1):
            row.append(min(previous[j] + 1, row[-1] + 1, previous[j - 1] + (word != other)))
        previous = row
    return previous[-1], len(first)


def whisper_base(data):
    import shutil
    from tempfile import NamedTemporaryFile

    base = data / "whisper-base"
    base.mkdir(exist_ok=True)
    for file in data.glob("whisper-*.*"):
        if file.suffix != ".partial":
            target = base / file.name.removeprefix("whisper-")
            if not target.exists():
                with NamedTemporaryFile(dir=base, delete=False) as copy:
                    temporary = Path(copy.name)
                    with file.open("rb") as source:
                        shutil.copyfileobj(source, copy)
                try:
                    temporary.replace(target)
                finally:
                    temporary.unlink(missing_ok=True)
    return base


def transcribe(data, waves, max_new_tokens=128):
    import torch
    from transformers import WhisperForConditionalGeneration, WhisperProcessor

    torch.set_num_threads(4)
    base = whisper_base(data)
    processor = WhisperProcessor.from_pretrained(base, local_files_only=True)
    model = WhisperForConditionalGeneration.from_pretrained(base, local_files_only=True).eval()
    predictions = []
    for offset in range(0, len(waves), 4):
        batch = processor.feature_extractor(waves[offset:offset + 4], sampling_rate=RATE,
                                             return_tensors="pt", return_attention_mask=True)
        with torch.inference_mode():
            ids = model.generate(input_features=batch.input_features, attention_mask=batch.attention_mask,
                                 max_new_tokens=max_new_tokens)
        predictions.extend(processor.tokenizer.batch_decode(ids, skip_special_tokens=True,
                                                             clean_up_tokenization_spaces=False))
    return predictions


def librispeech(data, out):
    import torch
    from transformers import WhisperForConditionalGeneration, WhisperProcessor
    from transformers.modeling_outputs import BaseModelOutput

    torch.set_num_threads(4)
    torch.manual_seed(SEED)
    training, test = read_librispeech(data)
    print(f"librispeech: {len(training)} training and {len(test)} test clips", flush=True)
    base = whisper_base(data)
    processor = WhisperProcessor.from_pretrained(base, local_files_only=True)
    model = WhisperForConditionalGeneration.from_pretrained(base, local_files_only=True)
    model.eval()
    model.requires_grad_(False)
    layer = model.model.decoder.layer_norm
    layer.requires_grad_(True)
    optimizer = torch.optim.AdamW(layer.parameters(), lr=0.001)

    def encode(waves):
        audio = processor.feature_extractor(waves, sampling_rate=RATE, return_tensors="pt",
                                            return_attention_mask=True)
        with torch.no_grad():
            return model.model.encoder(audio.input_features).last_hidden_state, audio.attention_mask

    def batches(rows, size):
        for index in range(0, len(rows), size):
            yield zip(*rows[index:index + size])

    def evaluate():
        errors = words = 0
        for waves, references in batches(test, 4):
            encoded, mask = encode(list(waves))
            with torch.no_grad():
                ids = model.generate(encoder_outputs=BaseModelOutput(last_hidden_state=encoded),
                                     attention_mask=mask, max_new_tokens=64)
            predictions = processor.tokenizer.batch_decode(ids, skip_special_tokens=True, normalize=True)
            for reference, decoded in zip(references, predictions):
                e, n = word_errors(processor.tokenizer.normalize(reference), decoded)
                errors += e
                words += n
        return errors / words, words

    baseline, count = evaluate()
    print(f"librispeech: baseline WER {baseline:.4f}", flush=True)
    losses = []
    for waves, references in batches(training, 4):
        encoded, _ = encode(list(waves))
        references = [ref.capitalize() for ref in references]
        labels = processor.tokenizer(references, padding=True, return_tensors="pt")
        targets = labels.input_ids[:, 1:].masked_fill(labels.attention_mask[:, 1:] == 0, -100)
        output = model(encoder_outputs=BaseModelOutput(last_hidden_state=encoded),
                       labels=targets, use_cache=False)
        optimizer.zero_grad()
        output.loss.backward()
        optimizer.step()
        losses.append(float(output.loss.detach()))
    after, _ = evaluate()
    model_path = out / "whisper-tiny-en-librispeech"
    model.save_pretrained(model_path)
    processor.save_pretrained(model_path)
    report(out, "librispeech", {
        "base_model": "openai/whisper-tiny.en", "tuned_parameters": sum(p.numel() for p in layer.parameters()),
        "training_examples": len(training), "test_examples": len(test), "reference_words": count,
        "baseline_wer": baseline, "adapted_wer": after, "mean_training_loss": float(np.mean(losses)),
        "test_split": "subset of dev-clean; train sample from train-clean-100",
    })


if __name__ == "__main__":
    trainers = {"speech-commands": speech_commands, "minds14": minds14, "librispeech": librispeech}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("track", choices=trainers)
    parser.add_argument("data", type=Path)
    parser.add_argument("output", type=Path)
    arguments = parser.parse_args()
    arguments.output.mkdir(parents=True, exist_ok=True)
    trainers[arguments.track](arguments.data, arguments.output)
