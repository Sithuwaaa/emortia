#!/usr/bin/env bash
# suite.sh - run every test file and exit non-zero if anything is wrong.
#
# bash, not sh, and on purpose: this uses `< <(find ...)` and pipefail,
# neither of which is POSIX. Git for Windows ships bash, so the hook
# that calls this works there as well as on the runner.
#
# WHY THIS IS IN THE REPOSITORY. It used to live in a scratch directory
# and be retyped from memory whenever it was needed, which is how it
# came to differ from the workflow it was meant to mirror, and how it
# ended up with fewer checks than CI. One copy, committed, is the point.
#
# It deliberately matches .github/workflows/test.yml, including the
# three states that workflow learned the hard way. A test file either
#
#   exits 0 and prints "N passed, 0 failed"   -> green
#   exits 2                                   -> COULD NOT RUN, and is
#        only acceptable if it is named in .github/expected-skips. A new
#        skip that is not on that list is a failure, and so is a run with
#        MORE skips than that file has entries: a test that quietly stops
#        running is the thing all of this exists to prevent. The names
#        and the number live in that one file, read by this script and by
#        .github/workflows/test.yml, so the two cannot drift apart.
#   anything else                             -> red
#
# and three more ways to be wrong, none of which look like a failure
# unless they are checked for:
#
#   the loop ended early     - count the files before and after
#   a summary that cannot be read - no "?" fallback, it is fatal
#   no files found at all    - the runner is wrong, not the code
#
# node runs with </dev/null. A command inside a `while read` loop that
# reads stdin swallows the loop's own input, which is what killed the
# first runs of the workflow mid-loop with no error at all.
#
# Every grep capture ends in "|| true" and that is load-bearing: grep
# exits 1 when it matches nothing, and under `set -e` that would kill
# the run at the first file that prints no summary.
#
# Run it by hand from anywhere in the repository:
#     .github/hooks/suite.sh

set -uo pipefail

cd "$(git rev-parse --show-toplevel)" || exit 1

# A HOOK NOBODY WIRED UP IS WORSE THAN NO HOOK, because it looks like
# cover. git never clones .git/hooks, so a fresh clone has the file
# sitting in .github/hooks doing nothing until core.hooksPath points at
# it. Running the suite by hand is the moment that omission can be
# noticed, so it is said here rather than discovered after a red push.
if [ "$(git config --get core.hooksPath || true)" != ".github/hooks" ]; then
  echo "note: the pre-commit hook is not wired up in this clone. To turn it on:"
  echo "      git config core.hooksPath .github/hooks"
  echo
fi

SKIPFILE=".github/expected-skips"
if [ ! -f "$SKIPFILE" ]; then
  echo "$SKIPFILE is missing - the skip ceiling is not recorded, so nothing"
  echo "would notice a test that stops running. Restore it before trusting a run."
  exit 1
fi
EXPECTED_SKIPS=$(grep -vE '^[[:space:]]*(#|$)' "$SKIPFILE" | tr -d '\r' | tr '\n' ' ')
skip_ceiling=$(printf '%s\n' $EXPECTED_SKIPS | grep -c . || true)
skip_ceiling=$(printf '%s' "$skip_ceiling" | tr -d ' ')

expected=$(find tools -name '*.test.js' | wc -l)
expected=$(printf '%s' "$expected" | tr -d ' ')

fail=0; skipped=0; files=0; total=0; unexpected_skip=0; unreadable=0

while IFS= read -r f; do
  files=$((files + 1))
  if out=$(node "$f" 2>&1 </dev/null); then code=0; else code=$?; fi
  summary=$(printf '%s\n' "$out" | grep -E '[0-9]+ passed, [0-9]+ failed' | tail -1 || true)
  passed=$(printf '%s' "$summary" | grep -oE '[0-9]+ passed' | grep -oE '[0-9]+' || true)
  failed=$(printf '%s' "$summary" | grep -oE '[0-9]+ failed' | grep -oE '[0-9]+' || true)

  if [ "$code" -eq 2 ]; then
    skipped=$((skipped + 1))
    case " $EXPECTED_SKIPS " in
      *" $f "*) echo "SKIPPED  $f  (declared - needs data not in the repository)" ;;
      *) unexpected_skip=$((unexpected_skip + 1))
         echo "UNEXPECTED SKIP  $f"
         echo "    it stopped running and is not a declared skip"
         printf '%s\n' "$out" | tail -10 ;;
    esac
    continue
  fi

  if [ -z "$passed" ] || [ -z "$failed" ]; then
    unreadable=$((unreadable + 1))
    echo "UNREADABLE  $f  (exit $code)"
    echo "    it ran but printed no 'N passed, M failed', so nothing checked it"
    printf '%s\n' "$out" | tail -10
    continue
  fi

  total=$((total + passed))
  if [ "$code" -ne 0 ] || [ "$failed" -ne 0 ]; then
    fail=$((fail + 1))
    echo "FAIL  $f  (exit $code, $failed failed)"
    printf '%s\n' "$out" | grep -A3 '^FAIL' | head -24
  fi
done < <(find tools -name '*.test.js' | sort)

echo "TOTALS: $files of $expected files, $skipped skipped of $skip_ceiling recorded, $total assertions, $fail failed"

# FEWER SKIPS THAN RECORDED IS GOOD NEWS THAT STILL NEEDS A COMMIT. If it
# were silent, the number would drift down on one machine and the ceiling
# would stay high everywhere else, which is the ceiling meaning nothing.
if [ "$skipped" -lt "$skip_ceiling" ]; then
  echo
  echo "note: $skipped skipped, $skip_ceiling recorded in .github/expected-skips."
  echo "      Either this machine has data a clean checkout does not, which is the"
  echo "      ordinary case, or a test no longer needs any - and then its line comes"
  echo "      out of that file in a commit that says why. CI sees the clean checkout."
fi

bad=0
[ "$skipped" -gt "$skip_ceiling" ] && { echo "$skipped file(s) skipped, but only $skip_ceiling are recorded in .github/expected-skips - coverage has gone somewhere"; bad=1; }
[ "$files" -eq 0 ]            && { echo "no test files were found - the runner is wrong, not the code"; bad=1; }
[ "$files" -ne "$expected" ]  && { echo "the loop ended early - $files of $expected files ran"; bad=1; }
[ "$unreadable" -ne 0 ]       && { echo "$unreadable file(s) ran but printed no readable result"; bad=1; }
[ "$unexpected_skip" -ne 0 ]  && { echo "$unexpected_skip file(s) stopped running that should have run"; bad=1; }
[ "$fail" -ne 0 ]             && { echo "$fail file(s) failed"; bad=1; }

[ "$bad" -eq 0 ] || exit 1
exit 0
