#!/usr/bin/env python3
"""Check the final compressed grid against the actual client geometry."""
from pathlib import Path
import subprocess

subprocess.run(['node', str(Path(__file__).with_name('surfaces.js'))], check=True)
