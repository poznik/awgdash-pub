#!/usr/bin/python3
"""Локальный исполнитель awg-edge. Один полный снимок на соединение."""
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import socket
import struct
import subprocess
import sys
import time

DEV = 'awg-edge'
IFB = 'ad-speed0'
TAG = 'awgdash-speed-v1'
ROOT = {DEV: '7a01:', IFB: '7a02:'}
BASE = Path('/run/awgdash-speed')
NET = ipaddress.ip_network('10.77.0.0/23')
STATE = 'state.json'


def require(test, error):
    if not test:
        raise ValueError(error)


def run(*args):
    p = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                       encoding='utf8', timeout=2, env={'PATH': '/usr/sbin:/usr/bin', 'LC_ALL': 'C'})
    if p.returncode:
        # Не журналируем ключи и содержимое ответа awg.
        raise RuntimeError(' '.join(args[:4]) + ' failed: ' + str(p.returncode))
    return p.stdout


def save(state):
    tmp = BASE / 'state.tmp'
    tmp.write_text(json.dumps(state))
    os.replace(tmp, BASE / STATE)


def load():
    path = BASE / STATE
    return json.loads(path.read_text()) if path.exists() else {'version': 0, 'at': 0, 'rules': {}}


def check_request(req, old, now):
    require(set(req) == {'version', 'at', 'interface', 'rules'} and req['interface'] == DEV, 'format')
    v, at = req['version'], req['at']
    require(type(v) is int and v >= max(1, old['version']) and type(at) is int
            and old['at'] <= at and now-45 <= at/1e9 <= now+2, 'stale')
    rules = req['rules']
    require(isinstance(rules, list) and len(rules) <= 510, 'rules')
    peers = {}
    if rules:
        link = json.loads(run('ip', '-j', '-d', 'link', 'show', 'dev', DEV))[0]
        require(link['linkinfo']['info_kind'] == 'amneziawg' and 'UP' in link['flags'], 'interface')
        for line in run('awg', 'show', DEV, 'allowed-ips').splitlines():
            parts = line.split()
            if len(parts) != 2 or not parts[1].endswith('/32'):
                continue
            addr = parts[1][:-3]
            peers[addr] = None if addr in peers else hashlib.sha256(parts[0].encode()).hexdigest()
    result = {}
    devices = set()
    for r in rules:
        require(set(r) == {'id', 'ip', 'key', 'down', 'up', 'until'}, 'fields')
        addr = r['ip']
        require(type(addr) is str and ipaddress.IPv4Address(addr) in NET
                and addr not in ('10.77.0.0', '10.77.0.1', '10.77.1.255')
                and addr not in result and type(r['key']) is str and peers.get(addr) == r['key'], 'peer')
        require(type(r['id']) is int and r['id'] > 0 and r['id'] not in devices, 'id')
        devices.add(r['id'])
        require(all(type(r[k]) is int and 1 <= r[k] <= 10000 for k in ('down', 'up')), 'rate')
        require(type(r['until']) is int and now < r['until'] <= now+120, 'expiry')
        result[addr] = r
    require(at != old['at'] or (v == old['version'] and result == old['rules']), 'replay')
    return result


def qdiscs(dev):
    return json.loads(run('tc', '-j', 'qdisc', 'show', 'dev', dev))


def ifb():
    # До загрузки модуля ifb команда ip -j link show type ifb может вернуть [{}, ...].
    index = next((i for i, name in socket.if_nameindex() if name == IFB), None)
    if index is None:
        return None
    link, = json.loads(run('ip', '-j', '-d', 'link', 'show', 'dev', IFB))
    require(link.get('ifname') == IFB and link.get('ifindex') == index
            and link.get('linkinfo', {}).get('info_kind') == 'ifb', 'foreign IFB')
    return link


def priority(addr):
    return 1000 + int(ipaddress.IPv4Address(addr)) - int(NET.network_address)


def inspect(state):
    """Проверка владения, в том числе при прерванной установке."""
    dev_index = socket.if_nametoindex(DEV)
    link = ifb()
    own = state.get('index') == dev_index
    if link:
        require(state.get('index') and link.get('ifalias') == TAG
                and link['ifindex'] == state.get('ifb', link['ifindex']), 'foreign IFB')
    allowed = {priority(a): a for a in state['rules']}
    roots, classes, filters = set(), {}, {}
    for dev in [DEV] + ([IFB] if link else []):
        h = ROOT[dev]
        for q in qdiscs(dev):
            if q.get('root') and q['handle'] == '0:' and (dev == IFB or q['kind'] == 'noqueue'):
                continue
            require(own or dev == IFB, 'foreign queue')
            if q.get('root') and q['kind'] == 'htb' and q['handle'] == h and str(q['options']['default']) == '0':
                roots.add(dev)
            elif q['kind'] == 'fq_codel' and q.get('parent', '').startswith(h) and int(q['parent'].split(':')[1],16) in allowed and q['handle'] == q['parent'].split(':')[1]+':':
                continue
            elif dev == DEV and q['kind'] == 'ingress' and q['handle'] == 'ffff:':
                roots.add('ingress')
            else:
                raise ValueError('foreign discipline')
        if dev not in roots:
            continue
        for line in run('tc', 'class', 'show', 'dev', dev, 'parent', h).splitlines():
            m = re.match(r'class htb '+h+r'([0-9a-f]+) root .*?rate ([0-9.]+)([KMG]?)bit ceil ([0-9.]+)([KMG]?)bit', line)
            require(m and int(m[1], 16) in allowed, 'foreign class')
            unit = {'': 1, 'K': 1000, 'M': 1000000, 'G': 1000000000}
            classes[dev, int(m[1], 16)] = (float(m[2])*unit[m[3]], float(m[4])*unit[m[5]])
    for hook in roots:
        dev, parent = (DEV, ['ingress']) if hook == 'ingress' else (hook, ['parent', ROOT[hook]])
        for f in json.loads(run('tc', '-j', 'filter', 'show', 'dev', dev, *parent)):
            p = f['pref']
            require(f['kind'] == 'flower' and f['protocol'] == 'ip' and p in allowed and not f.get('chain'), 'foreign filter')
            if 'options' not in f:
                continue
            o = f['options']
            key = 'dst_ip' if hook == DEV else 'src_ip'
            require(o['keys'] == {'eth_type': 'ipv4', key: allowed[p]} and (hook,p) not in filters, 'selector')
            if hook == 'ingress':
                actions = o['actions']
                require(len(actions) == 1 and actions[0]['kind'] == 'mirred' and actions[0]['to_dev'] == IFB
                        and actions[0]['direction'] == 'egress' and actions[0]['mirred_action'] == 'redirect', 'redirect')
            else:
                require(o['classid'] == ROOT[dev]+format(p, 'x') and not o.get('actions'), 'classid')
            filters[hook,p] = True
    return roots, classes, filters, link


def apply(state, wanted):
    roots, classes, filters, link = inspect(state)
    if wanted:
        if not link:
            run('ip', 'link', 'add', 'name', IFB, 'type', 'ifb')
            run('ip', 'link', 'set', 'dev', IFB, 'alias', TAG)
            state['ifb'] = socket.if_nametoindex(IFB)
            save(state)
        if not link or 'UP' not in link['flags']:
            run('ip', 'link', 'set', 'dev', IFB, 'txqueuelen', '1000', 'up')
        for dev,h in ROOT.items():
            if dev not in roots:
                run('tc', 'qdisc', 'add', 'dev', dev, 'root', 'handle', h, 'htb', 'default', '0')
        if 'ingress' not in roots:
            run('tc', 'qdisc', 'add', 'dev', DEV, 'handle', 'ffff:', 'ingress')
    for addr in state['rules'].keys() - wanted.keys():
        p = priority(addr)
        if ('ingress',p) in filters:
            run('tc', 'filter', 'del', 'dev', DEV, 'ingress', 'protocol', 'ip', 'pref', str(p))
        for dev,h in ROOT.items():
            if (dev,p) in filters:
                run('tc', 'filter', 'del', 'dev', dev, 'parent', h, 'protocol', 'ip', 'pref', str(p))
            if (dev,p) in classes:
                run('tc', 'class', 'del', 'dev', dev, 'classid', h+format(p,'x'))
    for addr,r in wanted.items():
        p = priority(addr)
        for dev,h in ROOT.items():
            cid = h + format(p,'x')
            rate = r['down' if dev == DEV else 'up']
            if classes.get((dev,p)) != (rate*1e6, rate*1e6):
                op = 'change' if (dev,p) in classes else 'add'
                run('tc', 'class', op, 'dev', dev, 'parent', h, 'classid', cid, 'htb',
                    'rate', str(rate)+'mbit', 'ceil', str(rate)+'mbit', 'burst', '16k', 'cburst', '16k', 'quantum', '1500')
            if (dev,p) not in classes:
                run('tc','qdisc','add','dev',dev,'parent',cid,'handle',format(p,'x')+':','fq_codel','limit','512')
            if (dev,p) not in filters:
                run('tc', 'filter', 'add', 'dev', dev, 'parent', h, 'protocol', 'ip', 'pref', str(p),
                    'flower', 'dst_ip' if dev == DEV else 'src_ip', addr+'/32', 'classid', cid)
        if ('ingress',p) not in filters:
            run('tc', 'filter', 'add', 'dev', DEV, 'ingress', 'protocol', 'ip', 'pref', str(p),
                'flower', 'src_ip', addr+'/32', 'action', 'mirred', 'egress', 'redirect', 'dev', IFB)
    if not wanted:
        if 'ingress' in roots:
            run('tc', 'qdisc', 'del', 'dev', DEV, 'ingress')
        if DEV in roots:
            run('tc', 'qdisc', 'del', 'dev', DEV, 'root', 'handle', ROOT[DEV])
        if link:
            run('ip', 'link', 'del', 'dev', IFB)
    roots, classes, filters, link = inspect(state)
    if wanted:
        require(roots == {DEV, IFB, 'ingress'} and link and 'UP' in link['flags'], 'incomplete')
        require(len(filters) == 3*len(wanted) and len(classes) == 2*len(wanted), 'filter count')
        for addr,r in wanted.items():
            for dev,field in [(DEV,'down'),(IFB,'up')]:
                require(classes[dev,priority(addr)] == (r[field]*1e6,)*2, 'rate mismatch')
    else:
        require(not roots and not link, 'cleanup')
        state.pop('index', None)
        state.pop('ifb', None)
    state['rules'] = wanted
    save(state)


def sync(req=None):
    state = load()
    now = time.time()
    boot = time.clock_gettime(time.CLOCK_BOOTTIME)
    if req is None:
        # Независимая уборка. При откате часов срок не продлевается.
        if not state.get('index'):
            return
        wanted = {a:r for a,r in state['rules'].items() if r['until'] > now and state.get('deadline',0)>boot}
        if wanted == state['rules'] and wanted:
            return
    else:
        wanted = check_request(req, state, now)
        if not wanted and not state.get('index'):
            state.update(at=req['at'], version=req['version'], rules={})
            save(state)
            return
        inspect(state)
        state.update(at=req['at'], version=req['version'])
    if wanted:
        state.setdefault('index', socket.if_nametoindex(DEV))
    state['rules'].update(wanted)
    state['deadline'] = 0
    save(state)
    try:
        apply(state, wanted)
        if wanted:
            state['deadline'] = boot + min(120, max(r['until'] for r in wanted.values())-now)
            save(state)
    except Exception:
        apply(state, {})
        raise


def main():
    os.umask(0o077)
    BASE.mkdir(mode=0o700, exist_ok=True)
    req = None
    if sys.argv[1:] != ['--expire']:
        conn = socket.socket(fileno=0)
        conn.settimeout(3)
        uid = struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1]
        require(uid == pwd.getpwnam('awgdash').pw_uid, 'sender')
        line = conn.makefile('rb').readline(131073)
        require(len(line) <= 131072 and line.endswith(b'\n'), 'size')
        req = json.loads(line)
        require(isinstance(req, dict), 'format')
    with (BASE / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        stamp = BASE / 'sweep'
        if req is not None and req.get('rules'):
            require(stamp.exists() and 0 <= time.time()-stamp.stat().st_mtime < 45, 'cleanup timer')
        sync(req)
        if req is None:
            stamp.touch()
    if req is not None:
        conn.sendall(b'OK\n')


if __name__ == '__main__':
    main()
