from pathlib import Path
import os
import select
import signal
import subprocess
import tempfile

script=(Path(__file__).resolve().parents[2] / 'entrypoint.sh').read_text()
launch=script[script.index('case "$TOOL" in'):]
assert '/usr/bin/python3 -I -c' in launch
with tempfile.TemporaryDirectory() as root:
    bin_dir=Path(root)
    shim=bin_dir/'setpriv'
    shim.write_text('#!/bin/sh\nshift 6\nexec "$@"\n')
    shim.chmod(0o755)
    def install(text):
        for name in ('claude','codex','goose'):
            path=bin_dir/name
            path.write_text('#!/bin/bash\n'+text)
            path.chmod(0o755)
    def launch_command(tool):
        prefix=f"""set -e
export PATH={root}:$PATH
CLIENT_PATH="$PATH"
HOST_UID=1000
HOST_GID=1000
SUPP_GROUPS=1000
TOOL={tool}
sleep 20 &
DOCKERD_PID=$!
docker() {{ if [ "$1" = ps ]; then echo fixture; else echo "stopping fixture"; fi; }}
"""
        return ['bash','-c',prefix+launch]
    install('IFS= read -r value; printf "%s:%s\\n" "${0##*/}" "$value"; exit 23\n')
    for tool in ('claude','codex','goose'):
        proc=subprocess.run(launch_command(tool),text=True,input='interactive\n',capture_output=True,timeout=5)
        assert proc.returncode==23 and f'{tool}:interactive' in proc.stdout and 'stopping fixture' in proc.stdout,proc
    install("""trap 'echo interrupted' INT
trap 'sleep .15; echo client-stopped; exit 0' TERM
echo ready
while :; do sleep .05; done
""")
    proc=subprocess.Popen(launch_command('claude'),stdout=subprocess.PIPE,text=True,start_new_session=True)
    def expect_line(expected):
        assert select.select([proc.stdout], [], [], 5)[0], expected
        assert proc.stdout.readline().strip() == expected

    try:
        expect_line("ready")
        os.killpg(proc.pid, signal.SIGINT)
        expect_line("interrupted")
        assert proc.poll() is None
        proc.send_signal(signal.SIGTERM)
        out, _ = proc.communicate(timeout=5)
        assert proc.returncode == 0 and "client-stopped\nstopping fixture" in out
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait(timeout=5)
print('All clients retain stdin and exit status. Ctrl-C remains SIGINT; TERM waits for successful client shutdown.')
