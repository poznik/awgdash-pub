// Только для локальной проверки формы. Каждый пример получает новый ключ,
// который не записывается в снимок, историю браузера или журнал действий.
export function base32(bytes) {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let text='',bits=0,buffer=0;
  for (const byte of bytes) {
    buffer=(buffer<<8)|byte;
    bits+=8;
    while (bits>=5) {
      bits-=5;
      text+=alphabet[(buffer>>>bits)&31];
    }
  }
  if (bits) text+=alphabet[(buffer<<(5-bits))&31];
  return text;
}

export async function exampleCode(bytes,seconds) {
  const counter=new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0,BigInt(Math.floor(seconds/30)));
  const key=await crypto.subtle.importKey('raw',bytes,{name:'HMAC',hash:'SHA-1'},false,['sign']);
  const signature=new DataView(await crypto.subtle.sign('HMAC',key,counter));
  const offset=signature.getUint8(19)&15;
  const value=signature.getUint32(offset)&0x7fffffff;
  return String(value%1000000).padStart(6,'0');
}

export async function startExample(box) {
  const bytes=crypto.getRandomValues(new Uint8Array(20));
  const seed=base32(bytes);
  const {qrcode}=await import('/qr.mjs');
  const qr=qrcode(0,'M');
  qr.addData('otpauth://totp/awgdash%20DEMO:local?secret='+seed+'&issuer=awgdash%20DEMO');
  qr.make();
  box.querySelector('.setup-qr').innerHTML=qr.createSvgTag(4,16);
  box.querySelector('[data-demo-key]').textContent=seed;
  const field=box.querySelector('[data-demo-code]');
  const tick=async()=>{ field.textContent=await exampleCode(bytes,Date.now()/1000); };
  await tick();
  const timer=setInterval(tick,1000);
  return {
    stop(){ clearInterval(timer);bytes.fill(0); },
    async verify(code) {
      const now=Date.now()/1000;
      return code===await exampleCode(bytes,now)||code===await exampleCode(bytes,now-30);
    },
  };
}
