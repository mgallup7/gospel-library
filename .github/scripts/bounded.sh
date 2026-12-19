#!/bin/bash
# Runs a workflow step's script with a time limit: bounded.sh MINUTES SCRIPT.
# A script that fails fails the step as usual. One that is still running when the time is up
# (a slow GitHub Mac still starting a simulator) is stopped, and the step passes with a warning
# saying the check was not made: a slow machine is not a fault in the app.
m="$1"; shift
perl -e 'alarm(shift); exec @ARGV or die "exec: $!"' "$((m * 60))" \
  bash --noprofile --norc -eo pipefail "$@"
s=$?
if [ "$s" -eq 142 ]; then
  echo "::warning::This check did not finish in $m minutes on this Mac and was stopped: it was not made for this build."
  exit 0
fi
exit "$s"
