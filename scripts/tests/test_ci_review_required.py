"""The review job is not a required job of the gate run the resolver reads (owner rule 2026-10-29);
the two gate jobs are (owner decision 2026-11-30), and the job that proves the decisions of the head."""

from pathlib import Path
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[2]
REQUIRED = ("gate-linux", "gate-macos", "gate-linux-proofs")


def resolver():
    text = (ROOT / ".github/workflows/pipeline-post-merge.yml").read_text()
    source = text.split("          python3 -I - <<'PY'\n", 1)[1].split(
        "\n          PY", 1
    )[0]
    namespace = {"__name__": "resolver_test"}
    exec(compile(textwrap.dedent(source), "trusted_resolver", "exec"), namespace)
    return namespace


def completed_jobs(*extra):
    # Source: the jobs of .github/workflows/gate.yml, the required checks of main and the proofs.
    names = [*REQUIRED, *extra]
    return [
        {"name": name, "status": "completed", "conclusion": "success"} for name in names
    ]


class ReviewIsNotRequiredTests(unittest.TestCase):
    def test_resolver_accepts_the_gate_jobs_without_any_review_job(self):
        namespace = resolver()
        namespace["_validate_jobs"](completed_jobs())

    def test_resolver_ignores_the_review_job_in_every_state(self):
        namespace = resolver()
        for conclusion in ("failure", "cancelled", "skipped", None):
            for status in ("completed", "in_progress", "queued"):
                with self.subTest(status=status, conclusion=conclusion):
                    jobs = completed_jobs("review")
                    review = next(job for job in jobs if job["name"] == "review")
                    review.update(status=status, conclusion=conclusion)
                    namespace["_validate_jobs"](jobs)

    def test_a_red_gate_job_still_blocks_with_a_green_review(self):
        namespace = resolver()
        for name in REQUIRED:
            for conclusion in ("failure", "cancelled", "skipped", None):
                with (
                    self.subTest(name=name, conclusion=conclusion),
                    self.assertRaises(namespace["PostMergeError"]),
                ):
                    jobs = completed_jobs("review")
                    next(job for job in jobs if job["name"] == name)["conclusion"] = (
                        conclusion
                    )
                    namespace["_validate_jobs"](jobs)

    def test_a_missing_or_doubled_gate_job_blocks(self):
        namespace = resolver()
        for name in REQUIRED:
            with self.subTest(missing=name), self.assertRaises(namespace["PostMergeError"]):
                namespace["_validate_jobs"](
                    [job for job in completed_jobs() if job["name"] != name]
                )
            with self.subTest(doubled=name), self.assertRaises(namespace["PostMergeError"]):
                namespace["_validate_jobs"](completed_jobs(name))

    def test_a_gate_job_still_running_blocks(self):
        namespace = resolver()
        jobs = completed_jobs()
        jobs[0].update(status="in_progress")
        with self.assertRaises(namespace["PostMergeError"]):
            namespace["_validate_jobs"](jobs)

    def test_the_resolver_source_names_no_review_job(self):
        text = (ROOT / ".github/workflows/pipeline-post-merge.yml").read_text()
        source = text.split("          python3 -I - <<'PY'\n", 1)[1].split(
            "\n          PY", 1
        )[0]
        for forbidden in ('"review"', "merge pending review", "review_pending"):
            self.assertNotIn(forbidden, source)

    def test_the_pipeline_has_no_review_job(self):
        # ADR-1120: the reviewer is claude-review.yml, never a Pipeline job.
        text = (ROOT / ".github/workflows/pipeline.yml").read_text()
        self.assertNotIn("\n  review:\n", text)
        merge = text.split("\n  merge:\n", 1)[1].split("\n  tag:\n", 1)[0]
        needs = next(x for x in merge.splitlines() if x.startswith("    needs:"))
        self.assertNotIn("review", needs)

    def test_the_gate_has_no_review_job(self):
        # The reviewer is claude-review.yml, never a job of the gate.
        text = (ROOT / ".github/workflows/gate.yml").read_text()
        self.assertNotIn("review", text.split("\njobs:\n", 1)[1].lower())


if __name__ == "__main__":
    unittest.main()
