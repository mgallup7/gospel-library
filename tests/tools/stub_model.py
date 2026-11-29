"""A stand-in for the search model, for tests where the real one cannot be fetched.

    python3 tests/tools/stub_model.py library.sqlite out_dir

Writes out_dir/{model_quantized.onnx, tokenizer.json, vocab.txt, config.json}: the same files,
names and tensor shapes as bge-small-en-v1.5, so embed.py and the app's semantic.js load it
unchanged. It is a bag of words: each of the library's commonest words has a fixed random
direction, weighted by how rare the word is, and a text's vector is their sum. Texts that share
uncommon words land near each other, which is enough for the tests to exercise search by meaning.
It is NOT the model the app ships.
"""
import json
import math
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from tokenizers import Tokenizer, models, normalizers, pre_tokenizers, processors

DIMS, WORDS = 384, 12000
SPECIAL = ["[PAD]", "[UNK]", "[CLS]", "[SEP]", "[MASK]"]
PREFIX = "represent this sentence for searching relevant passages".split()  # the query prefix carries no meaning


def main(db: str, out_dir: str) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db)
    df, n = Counter(), 0
    for (text,) in conn.execute("SELECT text FROM paragraphs"):
        n += 1
        df.update(set(re.findall(r"[a-z]+", (text or "").lower())))
    words = [w for w, _ in df.most_common(WORDS)]
    vocab = {t: i for i, t in enumerate(SPECIAL + words)}
    rng = np.random.default_rng(7)
    table = rng.standard_normal((len(vocab), DIMS)).astype(np.float32)
    table /= np.linalg.norm(table, axis=1, keepdims=True)
    for w in words:
        table[vocab[w]] *= math.log(1 + n / df[w]) ** 1.5
    for t in SPECIAL + [w for w in PREFIX if w in vocab]:
        table[vocab[t]] = 0
    ids = helper.make_tensor_value_info("input_ids", TensorProto.INT64, ["n", "len"])
    mask = helper.make_tensor_value_info("attention_mask", TensorProto.INT64, ["n", "len"])
    hidden = helper.make_tensor_value_info("last_hidden_state", TensorProto.FLOAT, ["n", 1, DIMS])
    nodes = [
        helper.make_node("Gather", ["table", "input_ids"], ["e"], axis=0),
        helper.make_node("Cast", ["attention_mask"], ["m"], to=TensorProto.FLOAT),
        helper.make_node("Unsqueeze", ["m", "last"], ["m3"]),
        helper.make_node("Mul", ["e", "m3"], ["em"]),
        helper.make_node("ReduceSum", ["em", "one"], ["last_hidden_state"], keepdims=1),
    ]
    graph = helper.make_graph(nodes, "bag", [ids, mask], [hidden], initializer=[
        numpy_helper.from_array(table, "table"),
        numpy_helper.from_array(np.array([-1], dtype=np.int64), "last"),
        numpy_helper.from_array(np.array([1], dtype=np.int64), "one"),
    ])
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 13)])
    model.ir_version = 8
    onnx.checker.check_model(model)
    onnx.save(model, str(out / "model_quantized.onnx"))
    tok = Tokenizer(models.WordPiece(vocab, unk_token="[UNK]", max_input_chars_per_word=100))
    tok.normalizer = normalizers.BertNormalizer(clean_text=True, handle_chinese_chars=True, strip_accents=True, lowercase=True)
    tok.pre_tokenizer = pre_tokenizers.BertPreTokenizer()
    tok.post_processor = processors.TemplateProcessing(single="[CLS] $A [SEP]", pair="[CLS] $A [SEP] $B:1 [SEP]:1",
                                                       special_tokens=[("[CLS]", vocab["[CLS]"]), ("[SEP]", vocab["[SEP]"])])
    tok.save(str(out / "tokenizer.json"))
    (out / "vocab.txt").write_text("\n".join(SPECIAL + words) + "\n", encoding="utf-8")
    (out / "config.json").write_text(json.dumps({"stand_in": True, "note": "a bag-of-words stand-in for tests, not bge-small-en-v1.5; " + "x" * 1000}), encoding="utf-8")
    print("stand-in model:", len(vocab), "tokens,", (out / "model_quantized.onnx").stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
