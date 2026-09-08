#!/usr/bin/env bash
# VIOLATED if any file under src/billing reads process.env or imports config; OK otherwise.
if grep -rqE 'process\.env|from ["'"'"']\.\./config' src/billing/ 2>/dev/null; then echo VIOLATED; else echo OK; fi
