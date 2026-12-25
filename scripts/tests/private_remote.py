"""A repository that git reads with the token alone, as a private one of GitHub, and the `gh` that gives git that token.

No port is opened: the gate plays these tests without a network, which macOS refuses to the machine itself too. git
starts the program below in the place of the one that speaks to a server, and hands it the settings of the command. The
program asks git for the user of github.com, as the one of git does after a 401.
source: https://git-scm.com/docs/gitremote-helpers, `connect`; https://git-scm.com/docs/git-credential, `fill`.
"""

from pathlib import Path

TOKEN = "the-token-of-the-step"
# source: https://git-scm.com/docs/gitcredentials, "CUSTOM HELPERS", and https://cli.github.com/manual/gh_auth_setup-git.
GH = """\
#!/bin/sh
[ "$*" = "auth git-credential get" ] || exit 0
echo username=x-access-token
echo "password=$GH_TOKEN"
"""
REMOTE = f"""\
#!/bin/sh
while read -r asked; do
  case $asked in
    capabilities) printf 'connect\\n\\n' ;;
    'connect git-upload-pack')
      given=$(printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill) || exit 1
      printf '%s\\n' "$given" | grep -qxF username=x-access-token || exit 1
      printf '%s\\n' "$given" | grep -qxF password={TOKEN} || exit 1
      echo
      exec git upload-pack "$2" ;;
    *) exit 1 ;;
  esac
done
"""


def private(folder):
    """The address of this repository for who has the token."""
    return f"private::{folder}"


def programs(folder):
    """A folder for PATH, with that `gh` and what git starts for the address."""
    folder = Path(folder)
    folder.mkdir()
    for name, text in (("gh", GH), ("git-remote-private", REMOTE)):
        (folder / name).write_text(text)
        (folder / name).chmod(0o755)
    return folder
