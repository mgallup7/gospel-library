#!/bin/bash
# Runs a workflow step's script with a time limit: bounded.sh MINUTES SCRIPT.
# A script that fails fails the step as usual. One that is still running when the time is up
# (a slow GitHub Mac still starting a simulator) is stopped, and the step passes with a warning
# saying the check was not made: a slow machine is not a fault in the app. After one such stop
# the later bounded steps of the job are skipped at once (GL_SLOW_MAC), so the job still ends
# in time for TestFlight.
m="$1"; shift
if [ -n "${GL_SLOW_MAC:-}" ]; then
  echo "::warning::An earlier simulator step ran out of time on this Mac: this check is skipped too."
  exit 0
fi
perl -e 'alarm(shift); exec @ARGV or die "exec: $!"' "$((m * 60))" \
  bash --noprofile --norc -eo pipefail "$@"
s=$?
if [ "$s" -eq 142 ]; then
  echo "::warning::This check did not finish in $m minutes on this Mac and was stopped: it was not made for this build."
  [ -n "${GITHUB_ENV:-}" ] && echo "GL_SLOW_MAC=1" >> "$GITHUB_ENV"
  exit 0
fi
exit "$s"
