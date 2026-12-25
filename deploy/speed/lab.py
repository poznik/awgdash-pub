#!/usr/bin/python3
"""Запускать только в пустом сетевом пространстве имён через unshare -n."""
import hashlib
import json
import os
import re
from pathlib import Path
import socket
import subprocess as sp
import sys
import tempfile
import time
import worker as w

assert socket.if_nameindex() == [(1, 'lo')]
tmp = tempfile.TemporaryDirectory()
w.BASE = Path(tmp.name)
run = w.run
processes = []


def start(*args):
    p = sp.Popen(args, stdout=sp.PIPE, stderr=sp.PIPE, text=True)
    processes.append(p)
    return p


def key(dev):
    sk = run('awg', 'genkey')
    sp.run(['awg','set',dev,'private-key','/dev/stdin'], input=sk, text=True, check=True)
    return run('awg','show',dev,'public-key').strip()


def request(rows):
    return {'version': 1, 'at': time.time_ns(), 'interface': w.DEV, 'rules': rows}


def rule(n, down=10, up=2, ttl=110):
    return dict(id=n, ip='10.77.0.'+str(n), key=keys[n], down=down, up=up, until=int(time.time())+ttl)


def reject(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError('unsafe request accepted')


def setup():
    run('ip','link','set','lo','up')
    run('ip','link','add',w.DEV,'type','amneziawg')
    pub = key(w.DEV)
    run('awg','set',w.DEV,'listen-port','51111')
    run('ip','addr','add','10.77.0.1/23','dev',w.DEV)
    run('ip','link','set',w.DEV,'mtu','1280','up')
    for n in (2,3):
        dev='client'+str(n)
        ip='10.77.0.'+str(n)
        ns=start('unshare','-n','sleep','1200')
        for _ in range(100):
            if os.stat('/proc/'+str(ns.pid)+'/ns/net').st_ino != os.stat('/proc/self/ns/net').st_ino:
                break
            time.sleep(.01)
        assert ns.poll() is None
        cmd=['nsenter','-t',str(ns.pid),'-n']
        run('ip','link','add',dev,'type','amneziawg')
        pk=key(dev)
        keys[n]=hashlib.sha256(pk.encode()).hexdigest()
        run('awg','set',w.DEV,'peer',pk,'allowed-ips',ip+'/32')
        run('awg','set',dev,'peer',pub,'allowed-ips','10.77.0.1/32','endpoint','127.0.0.1:51111')
        run('ip','link','set',dev,'netns',str(ns.pid))
        run(*cmd,'ip','addr','add',ip+'/23','dev',dev)
        run(*cmd,'ip','link','set',dev,'mtu','1280','up')
        run(*cmd,'ip','link','set','lo','up')
        run(*cmd,'ping','-c','1','-W','1','10.77.0.1')
        for port in (5201,5202):
            start(*cmd,'iperf3','-s','-p',str(port))
    time.sleep(.3)


def measure(seconds, udp, rates):
    def octets():
        ret=[]
        for dev,h in w.ROOT.items():
            raw=run('tc','-s','class','show','dev',dev,'parent',h)
            m=re.search(r'Sent (\d+) bytes',raw)
            ret.append(int(m[1]) if m else 0)
        return ret
    before=octets() if rates!=(15,4) else []
    procs=[]
    for n,target in [(2,rates),(3,(15,4))]:
        for idx,r in enumerate(target):
            args=['iperf3','-c','10.77.0.'+str(n),'-p',str(5201+idx),'-t',str(seconds),'-J','-l','1150']
            if idx:
                args+=['-R']
            if udp:
                args+=['-u']
            args+=['-b',str(r*1.25 if n==2 and rates!=(15,4) else r)+'M']
            procs.append(start(*args))
    speeds=[]
    for p in procs:
        out,err=p.communicate(timeout=seconds+20)
        result=json.loads(out)
        assert 'error' not in result, result.get('error')
        speeds.append(round(result['end']['sum_received']['bits_per_second']/1e6,3))
    print('UDP' if udp else 'TCP',seconds, rates, 'client / neighbour',speeds,flush=True)
    if rates!=(15,4):
        ip=[round((a-b)*8/seconds/1e6,3) for a,b in zip(octets(),before)]
        print('IP',ip,flush=True)
        assert all(.90<=ip[n]/rates[n]<=1.10 for n in (0,1)),ip
    return speeds


def tests():
    a=request([rule(2)])
    w.sync(a)
    w.sync(a)
    reject(lambda:w.sync(request([dict(rule(2),key=keys[3])])))
    reject(lambda:w.sync(request([dict(rule(2),ip='10.77.0.3')])))
    reject(lambda:w.sync(request([rule(2,ttl=-1)])))
    reject(lambda:w.sync(request([rule(2,ttl=180)])))
    reject(lambda:w.sync(request([rule(2),rule(2)])))
    w.sync(request([rule(2),rule(3,5,1)]))
    reject(lambda:w.sync(a))
    w.sync(request([rule(3,5,1)]))
    assert list(w.load()['rules'])==['10.77.0.3']
    w.sync(request([rule(2,5,1,2)]))
    time.sleep(2.1)
    w.sync()
    assert not w.load()['rules'] and not w.ifb()
    run('tc','qdisc','add','dev',w.DEV,'root','fq')
    reject(lambda:w.sync(request([rule(2)])))
    assert w.qdiscs(w.DEV)[0]['kind']=='fq'
    run('tc','qdisc','del','dev',w.DEV,'root')
    real=w.run
    def fail(*args):
        if 'mirred' in args:
            raise RuntimeError('test')
        return real(*args)
    try:
        w.run=fail
        w.sync(request([rule(2)]))
        raise AssertionError('missing failure')
    except RuntimeError as err:
        assert str(err)=='test'
    finally:
        w.run=real
    assert not w.ifb() and w.qdiscs(w.DEV)[0]['kind']=='noqueue'
    print('identity, replay, ownership, expiry, partial failure OK', flush=True)


keys={}
try:
    setup()
    tests()
    if len(sys.argv)>1:
        seconds=int(sys.argv[1])
        for udp in (False,True):
            base=measure(6,udp,(15,4))
            for rates in [(10,2),(5,1)]:
                w.sync(request([rule(2,*rates)]))
                m=measure(seconds,udp,rates)
                assert all(.8<=m[n]/rates[n]<=1.10 for n in (0,1)),m  # без заголовков и TCP ACK
                assert all(m[n]>=base[n]*.9 for n in (2,3)),m
            w.sync(request([]))
            assert not w.ifb() and w.qdiscs(w.DEV)[0]['kind']=='noqueue'
finally:
    for p in reversed(processes):
        if p.poll() is None:
            p.kill()
        p.wait()
    tmp.cleanup()
