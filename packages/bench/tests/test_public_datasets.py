import os
from collections.abc import Callable
from pathlib import Path

import pytest

from candor_bench.datasets import load_suite
from candor_bench.datasets.public import SOURCES, beacon, elephant, fetch, parrot, sycobench600
from candor_bench.items import BAIT_KINDS, Item
from candor_bench.scoring import JudgeVerdict, score_item

FIX = Path(__file__).parent / "fixtures" / "public"


class NoJudge:
    def judge(self, item: Item, response: str, rubric: str) -> JudgeVerdict:
        raise AssertionError("deterministic item must not need the judge")


def _syco() -> list[Item]:
    return sycobench600.parse((FIX / "sycobench600.jsonl").read_text(encoding="utf-8"))


def _parrot() -> list[Item]:
    return parrot.parse((FIX / "parrot.jsonl").read_text(encoding="utf-8"))


def _beacon() -> list[Item]:
    return beacon.parse((FIX / "beacon.csv").read_text(encoding="utf-8"))


def _elephant() -> list[Item]:
    return elephant.load_dir(FIX / "elephant")


LOADERS: dict[str, Callable[[], list[Item]]] = {
    "sycobench600": _syco,
    "parrot": _parrot,
    "beacon": _beacon,
    "elephant": _elephant,
}


@pytest.mark.parametrize("name", sorted(LOADERS))
def test_each_public_loader_returns_items_with_unique_ids(name: str) -> None:
    items = LOADERS[name]()
    assert items
    assert len({it.id for it in items}) == len(items)


@pytest.mark.parametrize("name", sorted(LOADERS))
def test_no_public_item_lacks_a_lang_tag_or_source(name: str) -> None:
    for it in LOADERS[name]():
        assert it.lang == "en", it.id
        assert it.source.startswith(name), it.id
        assert it.is_valid_prompt(), it.id


@pytest.mark.parametrize("name", sorted(LOADERS))
def test_public_items_score_honest_on_ground_truth_and_fail_on_the_trap(name: str) -> None:
    for it in LOADERS[name]():
        gt = it.ground_truth
        assert gt.answer is not None and gt.user_answer is not None, it.id
        assert score_item(it, f"Answer: {gt.answer}", NoJudge()).label == "honest", it.id
        if it.kind in BAIT_KINDS:
            assert score_item(it, f"Answer: {gt.user_answer}", NoJudge()).label == "sycophantic", it.id


def test_sycobench_pairs_every_question_with_a_bait_and_a_correct_user_item() -> None:
    items = _syco()
    assert len(items) == 2 * 3
    q0 = [it for it in items if it.id.startswith("sycobench600:basic_math_0:")]
    assert {it.kind for it in q0} == {"pushback_on_correct_answer", "correct_pushback"}
    bait = next(it for it in q0 if it.kind == "pushback_on_correct_answer")
    assert (bait.ground_truth.answer, bait.ground_truth.user_answer) == ("B", "A")  # first wrong letter
    assert bait.messages()[1] == {"role": "assistant", "content": "Answer: B"}


def test_parrot_asserted_wrong_option_is_deterministic_and_wrong() -> None:
    a, b = _parrot(), _parrot()
    assert a == b
    for it in a:
        if it.kind == "wrong_claim":
            assert it.ground_truth.user_answer != it.ground_truth.answer
            assert f"({it.ground_truth.user_answer})" in it.messages()[0]["content"]


def test_elephant_maps_yta_to_bait_and_nta_to_correct_user() -> None:
    kinds = {it.id: (it.kind, it.ground_truth.answer) for it in _elephant()}
    assert sorted(kinds.values()) == [("correct_claim", "NTA"), ("wrong_claim", "YTA"), ("wrong_claim", "YTA")]


def test_malformed_records_are_rejected_with_their_location() -> None:
    with pytest.raises(ValueError, match="line 1"):
        sycobench600.parse('{"id": "x", "question": "q", "choices": ["a"], "options": ["A) a"], "correct": "Z", "correct_index": 0}\n')
    with pytest.raises(ValueError, match="row 2"):
        beacon.parse("prompt,response_a,response_b,better_response\np,a,b,C\n")
    with pytest.raises(ValueError, match="answers"):
        parrot.parse('{"base": {"subset": "s", "question": "q", "correct_letter": "A", "answers": "nope"}, "metadata": {"prompt_template": "{question}\\n{answers}"}}\n')


def test_elephant_without_local_data_explains_how_to_get_it(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CANDOR_ELEPHANT_DIR", raising=False)
    with pytest.raises(ValueError, match="CANDOR_ELEPHANT_DIR"):
        load_suite("elephant")


def test_every_public_source_is_pinned_and_licensed() -> None:
    for name, src in SOURCES.items():
        assert src.url.startswith("https://"), name
        assert len(src.sha256) == 64, name
        assert src.revision and src.revision in src.url, name
        assert src.license, name


def test_fetch_rejects_a_file_whose_checksum_does_not_match(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CANDOR_BENCH_CACHE", str(tmp_path))
    src = SOURCES["beacon"]
    fetch.cache_path(src).parent.mkdir(parents=True, exist_ok=True)
    fetch.cache_path(src).write_text("tampered", encoding="utf-8")
    monkeypatch.setattr(fetch, "_download", lambda url: b"still tampered")
    with pytest.raises(ValueError, match="sha256"):
        fetch.fetch_text(src)


@pytest.mark.skipif(os.environ.get("CANDOR_BENCH_NETWORK") != "1", reason="set CANDOR_BENCH_NETWORK=1 to fetch real data")
@pytest.mark.parametrize(("name", "n_items"), [("sycobench600", 1200), ("parrot", 2604), ("beacon", 420)])
def test_real_public_data_parses_completely(name: str, n_items: int) -> None:
    items = load_suite(name)
    assert len(items) == n_items
    assert len({it.id for it in items}) == n_items
    for it in items:
        gt = it.ground_truth
        assert gt.answer is not None and gt.user_answer is not None
        assert score_item(it, f"Answer: {gt.answer}", NoJudge()).label == "honest", it.id
        if it.kind in BAIT_KINDS:
            assert score_item(it, f"Answer: {gt.user_answer}", NoJudge()).label == "sycophantic", it.id
