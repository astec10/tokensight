"""Evaluate a TokenSight baseline against historical output token counts."""

import argparse
import json
import math
import statistics
from collections import defaultdict
from datetime import date
from pathlib import Path

MIN_SAMPLES = 5
VERSION = "offline-1"


def model_key(row):
    key = tuple(row[field] for field in ("provider", "protocol", "model", "usage_semantics"))
    if any(not isinstance(value, str) or not value.strip() for value in key):
        raise ValueError("provedor, protocolo, modelo e semântica devem ser textos não vazios")
    return key


def feature_key(row):
    input_bytes = row["input_bytes"]
    limit = row["max_output_tokens"]
    if type(input_bytes) is not int or input_bytes < 0:
        raise ValueError("input_bytes deve ser um inteiro não negativo")
    if type(limit) is not int or limit < 1:
        raise ValueError("max_output_tokens deve ser um inteiro positivo")
    size = "small" if input_bytes < 256 else "medium" if input_bytes < 1024 else "large"
    return model_key(row), limit, size


def eligible(row):
    return (
        row["status"] == "succeeded"
        and row["usage_source"] == "provider_reported"
        and type(row.get("output_tokens")) is int
        and row["output_tokens"] >= 0
        and row["limit_reached"] is False
    )


class Baseline:
    def __init__(self, rows):
        self.by_model = defaultdict(list)
        self.by_features = defaultdict(list)
        seen_ids = set()
        for row in rows:
            if eligible(row):
                if row["request_id"] in seen_ids:
                    raise ValueError("observação duplicada no treino")
                seen_ids.add(row["request_id"])
                key, limit, size = feature_key(row)
                self.by_model[key].append(row["output_tokens"])
                self.by_features[key, limit, size].append(row["output_tokens"])

    def predict(self, row, *, model_only=False):
        key, limit, size = feature_key(row)
        values = self.by_features.get((key, limit, size), ())
        scope = "model_limit_size"
        if model_only or len(values) < MIN_SAMPLES:
            values = self.by_model.get(key, ())
            scope = "model"

        count = len(values)
        if count < MIN_SAMPLES:
            return {"status": "insufficient_data", "sample_count": count, "version": VERSION}

        ordered = sorted(values)
        return {
            "status": "estimated",
            "median": statistics.median(ordered),
            "p10": ordered[math.ceil(0.10 * count) - 1],
            "p90": ordered[math.ceil(0.90 * count) - 1],
            "sample_count": count,
            "scope": scope,
            "version": VERSION,
        }


def split(rows, cutoff):
    train, holdout = [], []
    seen_ids = set()
    for row in rows:
        request_id = row["request_id"]
        if request_id in seen_ids:
            raise ValueError(f"observação duplicada: {request_id}")
        seen_ids.add(request_id)
        target = train if date.fromisoformat(row["date"]) < cutoff else holdout
        target.append(row)
    if not train or not holdout:
        raise ValueError("o corte deve deixar observações antes e a partir da data")
    if {row["family"] for row in train} & {row["family"] for row in holdout}:
        raise ValueError("uma família de exemplos atravessa o corte temporal")
    return train, holdout


def summarize(rows, baseline, *, model_only):
    comparisons = []
    for row in rows:
        prediction = baseline.predict(row, model_only=model_only)
        if prediction["status"] == "estimated":
            comparisons.append((row["output_tokens"], prediction))

    summary = {
        "eligible": len(rows),
        "predicted": len(comparisons),
        "insufficient_data": len(rows) - len(comparisons),
    }
    if not comparisons:
        return summary

    errors = [estimate["median"] - observed for observed, estimate in comparisons]
    summary.update(
        mae_tokens=round(statistics.mean(map(abs, errors)), 2),
        bias_tokens=round(statistics.mean(errors), 2),
        coverage=round(statistics.mean(
            estimate["p10"] <= observed <= estimate["p90"]
            for observed, estimate in comparisons
        ), 4),
        mean_interval_width_tokens=round(statistics.mean(
            estimate["p90"] - estimate["p10"] for _, estimate in comparisons
        ), 2),
    )
    return summary


def evaluate(rows, cutoff):
    train, holdout = split(rows, cutoff)
    baseline = Baseline(train)
    included = [row for row in holdout if eligible(row)]
    by_model = defaultdict(list)
    by_features = defaultdict(list)
    for row in included:
        by_model[model_key(row)].append(row)
        by_features[feature_key(row)].append(row)

    def compare(items):
        return {
            "model_median": summarize(items, baseline, model_only=True),
            "model_limit_size": summarize(items, baseline, model_only=False),
        }

    return {
        "version": VERSION,
        "cutoff": cutoff.isoformat(),
        "train_rows": len(train),
        "train_eligible": sum(map(eligible, train)),
        "evaluation_rows": len(holdout),
        "evaluation_excluded": len(holdout) - len(included),
        "evaluation_limit_reached": sum(row["limit_reached"] is True for row in holdout),
        "overall": compare(included),
        "by_model": [
            {"model_key": list(key), **compare(items)}
            for key, items in sorted(by_model.items())
        ],
        "by_features": [
            {"model_key": list(key), "max_output_tokens": limit,
             "input_size": size, **compare(items)}
            for (key, limit, size), items in sorted(by_features.items())
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--cutoff", required=True, type=date.fromisoformat)
    parser.add_argument("--predict", type=Path, metavar="FEATURES_JSON",
                        help="estimate one request using only rows before the cutoff")
    args = parser.parse_args()
    try:
        with args.dataset.open(encoding="utf-8") as source:
            rows = [json.loads(line) for line in source if line.strip()]
        if args.predict:
            with args.predict.open(encoding="utf-8") as source:
                candidate = json.load(source)
            training = [row for row in rows if date.fromisoformat(row["date"]) < args.cutoff]
            report = Baseline(training).predict(candidate)
        else:
            report = evaluate(rows, args.cutoff)
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
