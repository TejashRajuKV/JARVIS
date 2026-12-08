"""Offline CPU training for MASSIVE, SLURP, Audio2Tool, and PersonaChat."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import re
import tarfile

import joblib
import numpy as np
import regex
from sklearn.feature_extraction import DictVectorizer
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import make_pipeline
from sklearn.linear_model import SGDClassifier


SEED = 412
LOCALES = ("en-US", "hi-IN", "te-IN", "kn-IN")
SLOTS = re.compile(r"\[([^:\]]+)\s*:\s*([^\]]+)\]")
WORDS = regex.compile(r"[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*|[^\s]")


def commands(classifier=True):
    if classifier:
        return make_pipeline(
            TfidfVectorizer(analyzer="char", ngram_range=(2, 5), min_df=2,
                            max_features=120_000, dtype=np.float32),
            SGDClassifier(loss="modified_huber", alpha=0.00001, random_state=SEED),
        )
    return make_pipeline(
        DictVectorizer(dtype=np.float32),
        SGDClassifier(loss="log_loss", alpha=0.00002, random_state=SEED),
    )


def normalized(text):
    return " ".join(WORDS.findall(text.casefold()))


def tagged(annotation):
    words, labels = [], []
    last = 0
    for match in SLOTS.finditer(annotation):
        outside = WORDS.findall(annotation[last:match.start()].casefold())
        inside = WORDS.findall(match[2].casefold())
        slot = match[1].strip()
        words.extend(outside + inside)
        labels.extend(["O"] * len(outside))
        labels.extend(f"{'I' if i else 'B'}-{slot}" for i in range(len(inside)))
        last = match.end()
    outside = WORDS.findall(annotation[last:].casefold())
    return words + outside, labels + ["O"] * len(outside)


def token_features(words):
    for index, word in enumerate(words):
        features = {"word": word, "start": index == 0, "digits": word.isdecimal()}
        for size in (1, 2, 3):
            features[f"prefix{size}"] = word[:size]
            features[f"suffix{size}"] = word[-size:]
        for offset in (-2, -1, 1, 2):
            neighbor = index + offset
            value = words[neighbor] if 0 <= neighbor < len(words) else ""
            features[f"context{offset}"] = value
            features[f"context{offset}_suffix"] = value[-3:]
        yield features


def spans(labels):
    result = set()
    start, slot = 0, None
    for i, label in enumerate([*labels, "O"]):
        prefix, _, current = label.partition("-")
        if prefix == "I" and slot == current:
            continue
        if slot is not None:
            result.add((start, i, slot))
        start, slot = i, (current if prefix != "O" else None)
    return result


def tagged_data(rows):
    return [tagged(row["annotation"]) for row in rows]


def scores(predicted, expected):
    return {"accuracy": float(np.mean(predicted == np.asarray(expected))), "examples": len(expected)}


def persist(out, name, model, metrics):
    joblib.dump(model, out / f"{name}.joblib", compress=3)
    (out / f"{name}.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
    print(name, json.dumps(metrics), flush=True)


def train_nlu(train, test, out, name):
    intent = commands()
    intent.fit([r["text"] for r in train], [r["intent"] for r in train])
    slot = commands(classifier=False)
    train_tagged = tagged_data(train)
    features = [feature for words, _ in train_tagged for feature in token_features(words)]
    labels = [label for _, tags in train_tagged for label in tags]
    slot.fit(features, labels)
    del features, labels, train_tagged
    metrics = {"training_examples": len(train), "test": {}}
    for locale in sorted({row["locale"] for row in test}):
        subset = [row for row in test if row["locale"] == locale]
        predictions = intent.predict([r["text"] for r in subset])
        test_tagged = tagged_data(subset)
        features = [feature for words, _ in test_tagged for feature in token_features(words)]
        predicted_tags = slot.predict(features)
        counts = Counter()
        start = 0
        for words, labels in test_tagged:
            if not words:
                continue
            actual = spans(labels)
            end = start + len(words)
            predicted = spans(predicted_tags[start:end])
            start = end
            counts.update({"correct": len(actual & predicted),
                           "expected": len(actual), "predicted": len(predicted)})
        denominator = max(1, counts["expected"] + counts["predicted"])
        metrics["test"][locale] = {
            **scores(predictions, [r["intent"] for r in subset]),
            "exact_span_f1": 2 * counts["correct"] / denominator,
            "gold_spans": counts["expected"],
        }
    persist(out, name, {"intent": intent, "slots": slot}, metrics)


def massive(data, out):
    train, test = [], []
    with tarfile.open(data / "massive.tgz") as archive:
        members = {Path(member.name).stem: member for member in archive
                   if member.isfile() and member.name.endswith(".jsonl")}
        for locale in LOCALES:
            with archive.extractfile(members[locale]) as source:
                for line in source:
                    row = json.loads(line)
                    target = {"train": train, "test": test}.get(row["partition"])
                    if target is not None:
                        target.append({"locale": locale, "text": row["utt"],
                                       "annotation": row["annot_utt"], "intent": row["intent"]})
    train_nlu(train, test, out, "massive")


def slurp(data, out):
    def read(split):
        with (data / f"slurp-{split}.jsonl").open(encoding="utf-8") as file:
            return [{"locale": "en", "text": r["sentence"], "annotation": r["sentence_annotation"],
                     "intent": r["intent"]} for r in map(json.loads, file)]
    train_nlu(read("train"), read("test"), out, "slurp")


def tool_records(data):
    import pyarrow.parquet as pq

    records = {}
    columns = ["query", "tool_name", "extracted_params", "path"]
    for number in (1, 2):
        for row in pq.read_table(data / f"tools-{number}.parquet", columns=columns).to_pylist():
            key = normalized(row["query"])
            if key not in records:
                params = row["extracted_params"]
                if isinstance(params, (bytes, str)):
                    params = json.loads(params)
                records[key] = {"query": row["query"], "tool": row["tool_name"],
                                "params": params or {}, "path": row["path"]}
    return list(records.values())


def audio2tool_split(data):
    rows = tool_records(data)
    # Multiple recordings of the same prompt collapse to one example before splitting.
    test = np.random.default_rng(SEED).choice(len(rows), int(.2 * len(rows)), replace=False)
    held_out = set(test)
    train = [row for i, row in enumerate(rows) if i not in held_out]
    test = [rows[i] for i in test]
    return train, test


def fit_tools(train):
    tool = commands()
    tool.fit([r["query"] for r in train], [r["tool"] for r in train])
    fields = defaultdict(Counter)
    for row in train:
        fields[row["tool"]][json.dumps(row["params"], sort_keys=True)] += 1
    # Learn common argument sets and prefer observed string values present in the transcript.
    return {"tool": tool, "parameter_templates": {name: counts.most_common() for name, counts in fields.items()}}


def score_tools(model, test):
    predictions = model["tool"].predict([r["query"] for r in test])
    exact = 0
    for name, row in zip(predictions, test):
        query = f" {normalized(row['query'])} "
        choices = [(json.loads(encoded), count) for encoded, count in model["parameter_templates"][name]]
        def rank(choice):
            arguments, frequency = choice
            mentioned = sum(isinstance(value, (str, int, float)) and
                            f" {normalized(str(value))} " in query for value in arguments.values())
            return mentioned, frequency
        arguments = max(choices, key=rank)[0]
        exact += bool(name == row["tool"] and arguments == row["params"])
    return {**scores(predictions, [r["tool"] for r in test]),
            "structured_call_exact_match": exact / len(test)}


def audio2tool(data, out):
    train, test = audio2tool_split(data)
    model = fit_tools(train)
    persist(out, "audio2tool", model, {
        "training_queries": len(train), "test": score_tools(model, test),
        "input": "reference transcripts of direct and parametric requests",
    })


def audio2tool_spoken(data, out):
    from concurrent.futures import ThreadPoolExecutor
    from importlib import import_module
    from urllib.parse import quote

    import requests

    audio = import_module("train-public-audio")
    train, test = audio2tool_split(data)
    rng = np.random.default_rng(SEED + 1)
    spoken_train = [train[i] for i in rng.choice(len(train), 96, replace=False)]
    spoken_test = [test[i] for i in rng.choice(len(test), 48, replace=False)]
    cache = data / "audio2tool-wav"
    cache.mkdir(exist_ok=True)

    def fetch(row):
        path = row["path"]
        target = cache / path.replace("/", "_")
        if not target.exists():
            url = "https://huggingface.co/datasets/RVtech/Audio2Tool/resolve/main/public/" + quote(path)
            with requests.get(url, timeout=(10, 30)) as response:
                response.raise_for_status()
                target.write_bytes(response.content)
        return audio.decode(target.read_bytes())

    with ThreadPoolExecutor(max_workers=8) as pool:
        waves = list(pool.map(fetch, spoken_train + spoken_test))
    print(f"audio2tool: downloaded {len(waves)} labeled spoken prompts", flush=True)
    predictions = audio.transcribe(data, waves, max_new_tokens=80)

    def with_transcripts(rows, transcripts):
        return [{**row, "query": prediction.strip()} for row, prediction in zip(rows, transcripts)]

    trained = with_transcripts(spoken_train, predictions[:len(spoken_train)])
    held_out = with_transcripts(spoken_test, predictions[len(spoken_train):])
    reference_model = fit_tools(train)
    model = fit_tools(train + trained)
    persist(out, "audio2tool-spoken", model, {
        "training_reference_queries": len(train), "training_audio_clips": len(trained),
        "reference_only_model_on_audio": score_tools(reference_model, held_out),
        "audio_augmented_model_on_audio": score_tools(model, held_out),
        "audio_augmented_model_on_reference_transcripts": score_tools(model, spoken_test),
        "transcriber": "openai/whisper-tiny.en",
    })


def minds14_asr(data, out):
    from importlib import import_module
    import pyarrow.parquet as pq
    from sklearn.model_selection import GroupShuffleSplit

    audio = import_module("train-public-audio")
    rows = []
    for shard in sorted(data.glob("minds-*.parquet")):
        source = pq.ParquetFile(shard)
        metadata = json.loads(source.schema_arrow.metadata[b"huggingface"])["info"]["features"]
        locales = metadata["lang_id"]["names"]
        labels = metadata["intent_class"]["names"]
        columns = ["transcription", "intent_class", "lang_id", "audio"]
        for batch in source.iter_batches(24, columns=columns):
            for item in batch.to_pylist():
                if locales[item["lang_id"]].startswith("en-") and item["transcription"].strip():
                    rows.append((item["transcription"], labels[item["intent_class"]], item["audio"]["bytes"]))
    groups = [normalized(row[0]) for row in rows]
    train, held_out = next(GroupShuffleSplit(test_size=.25, random_state=SEED).split(rows, groups=groups))
    rng = np.random.default_rng(SEED)
    test = rng.choice(held_out, min(len(held_out), 96), replace=False)
    model = commands()
    model.fit([rows[i][0] for i in train], [rows[i][1] for i in train])
    waveforms = [audio.decode(rows[i][2])[:audio.RATE * 29] for i in test]
    print(f"minds14-asr: decoding {len(waveforms)} held-out English clips", flush=True)
    transcripts = audio.transcribe(data, waveforms)
    expected = [rows[i][1] for i in test]
    persist(out, "minds14-asr", model, {
        "training_reference_queries": len(train), "locales": ["en-AU", "en-GB", "en-US"],
        "asr_transcripts": scores(model.predict(transcripts), expected),
        "reference_transcripts": scores(model.predict([rows[i][0] for i in test]), expected),
        "test_split": "normalized transcripts grouped; speaker IDs unavailable",
        "transcriber": "openai/whisper-tiny.en",
    })


def personachat(data, out):
    import math
    import torch
    from torch import nn
    from tokenizers import ByteLevelBPETokenizer

    torch.manual_seed(SEED)
    torch.set_num_threads(4)
    def turns(split):
        records = json.loads((data / f"persona-{split}.json").read_text(encoding="utf-8"))
        for conversation in records:
            profile = " ".join(conversation["personality"])
            for turn in conversation["utterances"]:
                yield profile, " <turn> ".join(turn["history"][-3:]), turn["candidates"][-1]

    train = list(turns("train"))
    validation = list(turns("valid"))
    tokenizer = ByteLevelBPETokenizer()
    tokenizer.train_from_iterator((" ".join(row) for row in train), vocab_size=2300, min_frequency=3,
                                   special_tokens=["<pad>", "<bos>", "<reply>", "<eos>", "<turn>"])
    generator = np.random.default_rng(SEED)
    training_ids = generator.choice(len(train), min(28_000, len(train)), replace=False)

    def encode(row):
        profile, history, response = tokenizer.encode_batch(list(row))
        prefix = [1, *profile.ids[:40], *history.ids[-56:], 2]
        target = [*response.ids[:39], 3]
        return prefix + target, [0] * (len(prefix) - 1) + target

    train_encoded = [encode(train[i]) for i in training_ids]
    validation_encoded = [encode(row) for row in validation]
    vocab = tokenizer.get_vocab_size()
    embedding = nn.Embedding(vocab, 96, padding_idx=0)
    recurrent = nn.GRU(96, 128, batch_first=True)
    readout = nn.Linear(128, vocab)
    params = [*embedding.parameters(), *recurrent.parameters(), *readout.parameters()]
    optimizer = torch.optim.AdamW(params, lr=0.002)

    def run(rows, update):
        nll, count = 0, 0
        for offset in range(0, len(rows), 64):
            batch = rows[offset:offset + 64]
            width = max(len(x) - 1 for x, _ in batch)
            inputs = torch.tensor([x[:-1] + [0] * (width + 1 - len(x)) for x, _ in batch])
            labels = torch.tensor([y + [0] * (width - len(y)) for _, y in batch])
            with torch.set_grad_enabled(update):
                hidden, _ = recurrent(embedding(inputs))
                active = labels != 0
                loss = nn.functional.cross_entropy(readout(hidden[active]), labels[active], reduction="sum")
                size = int(active.sum())
                if update:
                    optimizer.zero_grad()
                    (loss / size).backward()
                    torch.nn.utils.clip_grad_norm_(params, 1)
                    optimizer.step()
            nll += float(loss.detach())
            count += size
        return math.exp(nll / count)

    for epoch in range(3):
        order = generator.permutation(len(train_encoded))
        perplexity = run([train_encoded[i] for i in order], True)
        print(f"personachat epoch {epoch + 1}: training perplexity {perplexity:.2f}", flush=True)
    perplexity = run(validation_encoded, False)
    tokenizer.save(str(out / "personachat-tokenizer.json"))
    torch.save({"embedding": embedding.state_dict(), "gru": recurrent.state_dict(),
                "readout": readout.state_dict()}, out / "personachat.pt")
    metrics = {"training_turns": len(train_encoded), "validation_turns": len(validation_encoded),
               "validation_perplexity": perplexity, "epochs": 3}
    (out / "personachat.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
    print("personachat", json.dumps(metrics), flush=True)


if __name__ == "__main__":
    trainers = {"massive": massive, "slurp": slurp, "audio2tool": audio2tool,
                "audio2tool-spoken": audio2tool_spoken, "minds14-asr": minds14_asr,
                "personachat": personachat}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("track", choices=trainers)
    parser.add_argument("data", type=Path)
    parser.add_argument("output", type=Path)
    arguments = parser.parse_args()
    arguments.output.mkdir(parents=True, exist_ok=True)
    trainers[arguments.track](arguments.data, arguments.output)
