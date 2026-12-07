"""Run the TokenSight prompt set through the official Responses API."""

import argparse
import json
import os
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4

URL = "https://api.openai.com/v1/responses"
PROMPTS = Path(__file__).with_name("prompts.jsonl")


def read_jsonl(path):
    with path.open(encoding="utf-8-sig") as source:
        return [json.loads(line) for line in source if line.strip()]


def request_sample(prompt, model, limit, api_key):
    payload = json.dumps({
        "model": model, "input": prompt, "max_output_tokens": limit, "store": False,
    }).encode()
    request = Request(URL, data=payload, method="POST", headers={
        "Content-Type": "application/json", "Authorization": "Bearer " + api_key,
    })
    with urlopen(request, timeout=90) as response:
        return json.load(response)


def measurement(item, response, model, limit, duration_ms):
    usage = response.get("usage") or {}
    details = response.get("incomplete_details") or {}
    reason = details.get("reason")
    ended = response.get("status") == "completed"
    count = usage.get("output_tokens")
    sample_valid = type(count) is int and count >= 0
    return {
        "request_id": str(uuid4()), "family": item["id"], "theme": item["tema"],
        "date": datetime.now(UTC).date().isoformat(),
        "provider": "openai", "protocol": "responses_api",
        "model": response.get("model") or model, "requested_model": model,
        "usage_semantics": "provider_output_including_reasoning",
        "input_bytes": len(item["prompt"].encode()),
        "input_tokens": usage.get("input_tokens"),
        "max_output_tokens": limit,
        "output_tokens": count if sample_valid else None,
        "status": "succeeded" if ended else "incomplete",
        "usage_source": "provider_reported" if sample_valid else "missing",
        "limit_reached": reason == "max_output_tokens" or (sample_valid and count >= limit),
        "duration_ms": duration_ms,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=8)
    parser.add_argument("--start", type=int, default=1, help="first prompt index, starting at 1")
    parser.add_argument("--model")
    parser.add_argument("--max-output-tokens", type=int, default=512)
    parser.add_argument("--output", type=Path, default=Path("uso-api.jsonl"))
    parser.add_argument("--send", action="store_true", help="perform requests using OPENAI_API_KEY")
    args = parser.parse_args()
    prompts = read_jsonl(PROMPTS)
    if not 1 <= args.start <= len(prompts) or not 1 <= args.count <= len(prompts) - args.start + 1:
        parser.error("intervalo fora da lista de prompts")
    if not 16 <= args.max_output_tokens <= 1024:
        parser.error("use um limite de saída de 16 a 1024 tokens")
    selected = prompts[args.start - 1:args.start - 1 + args.count]
    if not args.send:
        print(json.dumps({"mode": "plan", "requests": len(selected),
                          "max_output_tokens_per_request": args.max_output_tokens,
                          "prompts": [{"id": row["id"], "tema": row["tema"]} for row in selected]},
                         ensure_ascii=True, indent=2))
        return 0
    api_key = os.getenv("OPENAI_API_KEY")
    if not args.model or not api_key:
        parser.error("--send exige --model e OPENAI_API_KEY")
    existing = read_jsonl(args.output) if args.output.exists() else []
    seen = {(row["family"], row["requested_model"], row["max_output_tokens"]) for row in existing}
    with args.output.open("a", encoding="utf-8") as destination:
        for index, item in enumerate(selected):
            if (item["id"], args.model, args.max_output_tokens) in seen:
                continue
            if index:
                time.sleep(1)
            started = time.monotonic()
            try:
                response = request_sample(item["prompt"], args.model, args.max_output_tokens, api_key)
            except HTTPError as error:
                print(f"Lote interrompido em {item['id']}: HTTP {error.code}.")
                return 1
            except (URLError, TimeoutError, ValueError):
                print(f"Lote interrompido em {item['id']}: entrega ou resposta não confirmada.")
                return 1
            result = measurement(item, response, args.model, args.max_output_tokens,
                                 round((time.monotonic() - started) * 1000))
            destination.write(json.dumps(result, ensure_ascii=True) + "\n")
            destination.flush()
            print(item["id"], result["status"], result["output_tokens"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
