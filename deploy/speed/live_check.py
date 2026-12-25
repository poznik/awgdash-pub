#!/usr/bin/python3
"""Разовая короткая проверка до общего запуска. Запуск от root на хабе."""
import hashlib
import json
import os
from pathlib import Path
import pwd
import socket
import subprocess as sp
import sys
import tempfile
import time

import worker as w
import probe

run = w.run
assert os.geteuid() == 0 and len(sys.argv) == 2
assert not w.load()['rules'] and not w.ifb()
assert [q['kind'] for q in w.qdiscs(w.DEV)] == ['noqueue']
assert not any(name == 'ad-check' for _,name in socket.if_nameindex())
user = pwd.getpwnam('awgdash')


def send(version, rules):
    req = json.dumps(dict(at=time.time_ns(),version=version,interface=w.DEV,rules=rules))+'\n'
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(8)
        os.setegid(user.pw_gid)
        os.seteuid(user.pw_uid)
        try:
            s.connect('/run/awgdash-speed.sock')
        finally:
            os.seteuid(0)
            os.setegid(0)
        s.sendall(req.encode())
        assert s.recv(64) == b'OK\n'


def measure(cmd, addr, down, up):
    start=time.monotonic()+.5
    with sp.Popen(cmd+['python3','-B',probe.__file__,addr,'10.77.0.1',str(up),str(start)],stdout=sp.PIPE) as client:
        received=probe.measure('10.77.0.1',addr,down,start)
        sent=float(client.communicate(timeout=3)[0])
    print('expected',down,up,'IP down/up',sent,received,flush=True)
    assert .90<=sent/down<=1.10 and .90<=received/up<=1.10


def test(d):
    ns=sp.Popen(['unshare','-n','sleep','100'])
    local=False
    try:
        cmd=['nsenter','-t',str(ns.pid),'-n']
        for _ in range(100):
            if os.stat('/proc/'+str(ns.pid)+'/ns/net').st_ino != os.stat('/proc/self/ns/net').st_ino:
                break
            time.sleep(.02)
        assert ns.poll() is None and len(json.loads(run(*cmd,'ip','-j','link','show')))==1
        run('ip','link','add','ad-check','type','amneziawg')
        local=True
        run('ip','link','set','ad-check','netns',str(ns.pid))
        local=False
        fields=[s for s in d['config'].splitlines() if s.split(' = ')[0] not in ('Address','DNS','MTU','AllowedIPs')]
        conf='\n'.join(fields)+'\nAllowedIPs = 10.77.0.1/32\n'
        res=sp.run(cmd+['awg','setconf','ad-check','/dev/stdin'],input=conf,text=True,capture_output=True)
        assert res.returncode==0, 'client configuration'
        pk=run(*cmd,'awg','show','ad-check','public-key').strip()
        addr=d['ip']
        run(*cmd,'ip','link','set','lo','up')
        run(*cmd,'ip','addr','add',addr+'/23','dev','ad-check')
        run(*cmd,'ip','link','set','ad-check','mtu','1280','up')
        run(*cmd,'ping','-c','2','-W','2','10.77.0.1')
        assert json.loads(run('ip','-j','route','get',addr))[0]['dev']==w.DEV
        for down,up in [(10,2),(5,1)]:
            r=dict(id=d['id'],ip=addr,key=hashlib.sha256(pk.encode()).hexdigest(),
                   down=down,up=up,until=int(time.time())+45)
            send(d['version'],[r])
            assert list(w.load()['rules'])==[addr]
            measure(cmd,addr,down,up)
        send(d['version'],[])
        assert not w.ifb() and [q['kind'] for q in w.qdiscs(w.DEV)]==['noqueue']
        run(*cmd,'ping','-c','1','-W','1','10.77.0.1')
        print('unlimited after cleanup, tunnel reachable',flush=True)
    finally:
        if local:
            run('ip','link','del','ad-check')
        ns.kill()
        ns.wait()
        if w.load()['rules']:
            send(d['version'],[])


with tempfile.TemporaryDirectory(prefix='awgdash-canary-',dir='/run') as temp:
    root=Path(temp)
    os.chown(temp,user.pw_uid,user.pw_gid)
    job=sp.Popen(['systemd-run','--quiet','--wait','--pipe','--collect','--uid=awgdash','--gid=awgdash',
                  '-p','EnvironmentFile=/etc/awgdash/awgdash.env',
                  '-p','AmbientCapabilities=CAP_NET_ADMIN CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE CAP_FOWNER CAP_CHOWN',
                  '-E','AWGDASH_CANARY_DIR='+temp,sys.argv[1],'-test.run','^TestSpeedCanary$'])
    try:
        for i in range(150):
            if (root/'client').exists() or job.poll() is not None:
                break
            time.sleep(.1)
        assert (root/'client').is_file(), 'canary creation'
        test(json.loads((root/'client').read_bytes()))
    finally:
        (root/'done').touch()
        assert job.wait(timeout=25)==0, 'verify test peer removal'
