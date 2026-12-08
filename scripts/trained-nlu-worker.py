"""Serve JARVIS intent nominations over stdin/stdout using trusted local checkpoints."""
import argparse
import json
import os
from pathlib import Path
import tempfile
import sys

import numpy as np
from sklearn.feature_extraction.text import CountVectorizer, TfidfTransformer


MODELS = ("massive", "slurp")


def install(source, target):
    import joblib

    target.mkdir(parents=True, exist_ok=True)
    for name in MODELS:
        model = joblib.load(source / f"{name}.joblib")["intent"]
        vectorizer, classifier = (step for _, step in model.steps)
        with tempfile.NamedTemporaryFile(dir=target, suffix=".npz", delete=False) as stream:
            file = Path(stream.name)
        try:
            np.savez_compressed(file, features=vectorizer.get_feature_names_out().astype(str),
                                idf=vectorizer.idf_, labels=classifier.classes_.astype(str),
                                coefficients=classifier.coef_, intercepts=classifier.intercept_)
            os.replace(file, target / f"{name}.npz")
        finally:
            file.unlink(missing_ok=True)


def load(file):
    with np.load(file, allow_pickle=False) as data:
        features, labels = data["features"], data["labels"]
        idf, weights, intercepts = data["idf"], data["coefficients"], data["intercepts"]
    if not 2 <= len(labels) <= 200 or not 1 <= len(features) <= 120_000:
        raise ValueError("Unexpected checkpoint dimensions")
    if idf.shape != features.shape or weights.shape != (len(labels), len(features)) or intercepts.shape != labels.shape:
        raise ValueError("Checkpoint dimensions do not match")
    vocabulary = {token: index for index, token in enumerate(features.tolist())}
    counts = CountVectorizer(analyzer="char", ngram_range=(2, 5), dtype=np.float32, vocabulary=vocabulary)
    tfidf = TfidfTransformer()
    tfidf.idf_ = idf
    tfidf.n_features_in_ = len(features)
    return counts, tfidf, labels, weights, intercepts


def send(payload):
    print(json.dumps(payload, allow_nan=False), flush=True)


def run(directory):
    models = {}
    for name in MODELS:
        try:
            model = load(directory / f"{name}.npz")
        except Exception:
            continue
        models[name] = model
    send({"models": list(models)})
    if not models:
        return

    for line in sys.stdin:
        request = json.loads(line)
        predictions = []
        try:
            for name, (counts, tfidf, labels, weights, intercepts) in models.items():
                if name == "slurp" and request["language"] != "en":
                    continue
                features = tfidf.transform(counts.transform([request["text"]]))
                scores = (features @ weights.T + intercepts)[0]
                runner_up, best = scores.argsort()[-2:]
                predictions.append({"model": name, "label": str(labels[best]),
                                    "score": float(scores[best]), "margin": float(scores[best] - scores[runner_up])})
            send({"id": request["id"], "predictions": predictions})
        except Exception:
            send({"id": request["id"], "predictions": []})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--install-from", type=Path)
    args = parser.parse_args()
    if args.install_from:
        install(args.install_from, args.directory)
    else:
        run(args.directory)
