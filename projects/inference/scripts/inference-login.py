#!/usr/bin/env python3
"""Run with projects/inference/.venv/bin/python; supports macOS and Ubuntu."""
import runpy
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
runpy.run_module("inference.cli", run_name="__main__")
