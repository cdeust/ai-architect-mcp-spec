"""GitHub binds a merge to the head alone. What else can change is read again right before it, by requests of its own: the
pull request, what its reviews say, its threads, and what git says of main as it is then."""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from resolver_played import (
    BRANCH,
    HEAD,
    MERGED,
    PR,
    REPO,
    START,
    FakeGitHub,
    PlayedGit,
    attempt,
    event,
    gate_run,
    given,
    request_run,
    resolver,
    review_run,
    thread,
    verdict_job,
)

NOW = "9" * 40


class ReadAgainTests(unittest.TestCase):
    """GitHub binds a merge to the head alone. What else can change is read again right before it."""

    def merges(self, api, says=given()):
        """The refusal, or None when it merges."""
        ns = resolver(says)
        try:
            ns["merge"](ns["ready"](ns["Judged"](api.pr, api, PlayedGit(says))), REPO, api)
        except ns["PostMergeError"] as refused:
            self.assertEqual(api.writes, [])
            self.waits = isinstance(refused, ns["Held"])
            return str(refused)
        self.assertEqual(len(api.writes), 1)
        return None

    def test_what_changed_while_the_review_was_read_holds_the_merge(self):
        repo = {"full_name": REPO}
        for change, said in (
            ({"title": "ci: x (do not merge)"}, "merge held: the title of this pull request says so"),
            ({"labels": [{"name": "hold"}]}, "merge held: a label of this pull request says so"),
            ({"draft": True}, "merge held: this pull request is closed, or a draft"),
            ({"state": "closed"}, "merge held: this pull request is closed, or a draft"),
            ({"base": {"ref": "next", "repo": repo}}, "PR base is not this main"),
            ({"head": {"ref": BRANCH, "sha": NOW, "repo": repo}}, "PR head advanced after testing"),
        ):
            with self.subTest(change):
                api = FakeGitHub()
                request = api.request

                def changed(method, path, body=None, change=change):
                    given = request(method, path, body)
                    return {**given, **change} if path == f"/repos/{REPO}/pulls/7" else given

                api.request = changed
                self.assertEqual(self.merges(api)[: len(said)], said)
                # A pull request that now goes to another branch than main is not the one that was tested.
                self.assertEqual(self.waits, said != "PR base is not this main")

    def test_a_thread_left_meanwhile_holds_the_merge(self):
        api, read = FakeGitHub(), []
        request = api.request

        def one_more(method, path, body=None):
            if path == "/graphql":
                read.append(path)
                api.threads = [[thread()]] if len(read) == 2 else [[]]
            return request(method, path, body)

        api.request = one_more
        said = self.merges(api)
        self.assertEqual(said.split(". ")[0], 'merge held: 1 open review thread(s): "scripts/a.py":12')
        self.assertEqual(len(read), 2)

    def test_what_main_became_meanwhile_holds_the_merge(self):
        answers = [given(), given(files=(".github/gate/judge.sh",))]
        said = self.merges(FakeGitHub(), lambda: answers.pop(0))
        self.assertEqual(said[: len("merge held: the PR changes what judges")], "merge held: the PR changes what judges")
        self.assertEqual(answers, [])

    def test_each_request_is_made_again_right_before_the_merge(self):
        """Nothing that GitHub said at first is kept, and what is asked twice is asked in the same order."""
        api = FakeGitHub(requests=[request_run(50)], left={600: "claude-review-asked-by-50-1"})
        self.assertIsNone(self.merges(api))
        [*asked, merge] = api.asked
        self.assertEqual(merge, f"/repos/{REPO}/pulls/{PR}/merge")
        again = asked.index(f"/repos/{REPO}/pulls/{PR}")
        self.assertEqual(asked[:again], asked[again + 1 :])
        self.assertTrue([path for path in asked[:again] if "/actions/" in path])


class ReviewReadAgainTests(unittest.TestCase):
    """What the reviews of the head say can change while the rest is read: another review is asked for, one starts, or
    one that ran ends. The first verdict lets no merge in then."""

    def resolved(self, change, **has):
        """What the resolver says of a pull request that is approved when it is read first, and of which GitHub says
        what `change` leaves from the first look at its threads on: the reviews are read before those."""
        api, left = FakeGitHub(**has), [change]
        request = api.request

        def then(method, path, body=None):
            given = request(method, path, body)
            if path == "/graphql" and left:
                left.pop()(api)
            return given

        api.request = then
        ns = resolver()
        try:
            ns["resolve"](event(gate_run()), REPO, api, attempt())
        except ns["Held"] as held:
            said = str(held)
        else:
            said = None
        self.assertEqual(left, [])
        return said, [method for method, *_ in api.writes], api

    def held(self, change, said, **has):
        given, writes, _ = self.resolved(change, **has)
        self.assertEqual((given or "")[: len(said) + 12], f"merge held: {said}")
        self.assertEqual(writes, [])

    def test_a_review_that_was_asked_for_meanwhile_and_has_not_begun_holds_the_merge(self):
        def asked(api):
            api.requests.append(request_run(51))

        said = "the last request for a Claude review of this head has no review yet"
        self.held(asked, said)
        # One that had its answer at first does not answer for the one after it.
        self.held(asked, said, requests=[request_run(50)], left={600: "claude-review-asked-by-50-1"})

    def test_a_review_that_began_meanwhile_holds_the_merge(self):
        def begins(api):
            run = review_run(601, status="in_progress", conclusion=None)
            api.reviews[601], api.jobs_of[601], api.left[601] = run, [], f"claude-review-of-{PR}"

        def is_started_again(api):
            api.reviews[600].update(status="queued", conclusion=None, run_attempt=2)

        for change in (begins, is_started_again):
            with self.subTest(change.__name__):
                self.held(change, "a Claude review of this head has not ended", started={(600, 1): "2026-12-02T00:10:00Z"})

    def test_a_review_that_blocked_meanwhile_holds_the_merge(self):
        def blocks(api):
            api.reviews[601], api.left[601] = review_run(601), f"claude-review-of-{PR}"
            api.jobs_of[601] = [verdict_job("block")]

        def blocks_when_started_again(api):
            api.reviews[600].update(run_attempt=2, run_started_at="2026-12-03T00:00:00Z")
            api.jobs_of[600] = [verdict_job("approve"), verdict_job("block", attempt=2)]

        for change in (blocks, blocks_when_started_again):
            with self.subTest(change.__name__):
                self.held(change, "Claude review verdict is block")

    def test_a_review_of_another_head_that_blocked_meanwhile_holds_the_merge(self):
        def blocks(api):
            api.reviews[601], api.left[601] = review_run(601, NOW), f"claude-review-of-{PR}"
            api.jobs_of[601] = [verdict_job("block")]

        self.held(blocks, "a Claude review of another head of this pull request was made since the last one")

    def test_what_did_not_change_is_merged_and_no_model_is_asked(self):
        """Nor by a review that came meanwhile and approves. Only the merge is asked for: GitHub is read otherwise."""

        def approves(api):
            api.reviews[601], api.left[601] = review_run(601), f"claude-review-of-{PR}"
            api.jobs_of[601] = [verdict_job("approve")]

        for change in (lambda api: None, approves):
            with self.subTest(change.__name__):
                said, writes, api = self.resolved(change)
                self.assertEqual((said, writes), (None, ["PUT"]))
                self.assertEqual(api.pr["merge_commit_sha"], MERGED)

    def test_a_verdict_on_what_is_no_more_the_diff_of_the_head_holds_the_merge(self):
        """main took a commit of the head meanwhile: its change starts elsewhere, and the review read another one."""
        starts = [START, NOW]
        api, ns = FakeGitHub(), resolver()
        with self.assertRaisesRegex(ns["Held"], "read it from another base"):
            ns["ready"](ns["Judged"](api.pr, api, PlayedGit(start=lambda: starts.pop(0))))
        self.assertEqual(starts, [])


if __name__ == "__main__":
    unittest.main()
