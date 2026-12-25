"""Парные секундные замеры IP на двух концах тестового туннеля."""
import socket
import sys
import threading
import time


def measure(local, peer, rate, start):
    packet = bytes(1150)
    # Обе стороны посылают на 30 % больше заданного лимита, по одному
    # UDP-пакету. Считаем принятые байты вместе с заголовками IPv4 и UDP.
    bits = (len(packet)+28)*8
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.bind((local, 5217))
        sock.connect((peer, 5217))
        sock.settimeout(.05)
        def transmit():
            t = start
            while t < start+7:
                time.sleep(max(0,t-time.monotonic()))
                try:
                    sock.send(packet)
                except ConnectionRefusedError:
                    pass
                t += bits/(rate*1.3e6)
        thread=threading.Thread(target=transmit)
        thread.start()
        count=0
        while time.monotonic() < start+7.2:
            try:
                buf=sock.recv(2048)
            except (TimeoutError,ConnectionRefusedError):
                continue
            if len(buf)==len(packet) and start+1<=time.monotonic()<start+6:
                count+=1
        thread.join()
    return round(count*bits/5e6,3)


if __name__=='__main__':
    print(measure(sys.argv[1],sys.argv[2],int(sys.argv[3]),float(sys.argv[4])))
