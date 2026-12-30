export type MusicInfo = {
  title?: string; artist?: string; album?: string; genre?: string;
  duration?: number; bytes?: number; cover?: boolean;
};

async function artwork(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > 4_000_000) return;
  const image = await createImageBitmap(new Blob([bytes.slice()]), {resizeWidth: 240, resizeHeight: 240});
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 240;
  canvas.getContext('2d')?.drawImage(image,0,0,240,240);
  image.close();
  return canvas.toDataURL('image/jpeg', .82);
}

// Only parse bounded ID3v2.3/4 frames from files explicitly selected for upload.
export async function inspectMusic(file: File) {
  const info: MusicInfo = {};
  const bytes = new Uint8Array(await file.slice(0, 5_000_000).arrayBuffer());
  const ascii = new TextDecoder('latin1');
  const integer = (start: number, bits: number) =>
    bytes.subarray(start,start+4).reduce((n,b)=>n * 2**bits + b,0);
  let cover: string | undefined;
  if (ascii.decode(bytes.slice(0,3))==='ID3' && [3,4].includes(bytes[3])) {
    const end = Math.min(bytes.length, 10+integer(6,7));
    const fields = {TIT2:'title', TPE1:'artist', TALB:'album', TCON:'genre'} as const;
    let coverBytes: Uint8Array | undefined;
    for(let pos=10;pos+10<=end;) {
      const frame = ascii.decode(bytes.subarray(pos,pos+4));
      const size = integer(pos+4, bytes[3]===4 ? 7 : 8);
      pos+=10;
      if (!size || pos+size>end) break;
      const data = bytes.subarray(pos,pos+size);
      pos+=size;
      if (Object.hasOwn(fields,frame)) {
        const encoding=['latin1',data[1]===254?'utf-16be':'utf-16le','utf-16be','utf-8'][data[0]];
        info[fields[frame as keyof typeof fields]]=new TextDecoder(encoding).decode(data.subarray(1,1025)).replace(/\0/g,'').trim().slice(0,160);
      } else if (frame==='APIC' && !coverBytes) {
        const start = data.findIndex((b,i)=> (b===255 && data[i+1]===216) || (b===137 && data[i+1]===80));
        if (start>0) coverBytes = data.subarray(start);
      }
    }
    if (coverBytes) cover = await artwork(coverBytes).catch(() => undefined);
  }
  const url = URL.createObjectURL(file);
  try {
    await new Promise<void>(resolve=>{
      const media = document.createElement('audio');
      const done = () => {
        clearTimeout(timeout);
        if(Number.isFinite(media.duration)) info.duration=media.duration;
        media.removeEventListener('error', done);
        media.removeEventListener('loadedmetadata', done);
        media.removeAttribute('src');
        resolve();
      };
      const timeout = setTimeout(done, 3500);
      media.preload='metadata';
      media.addEventListener('loadedmetadata', done);
      media.addEventListener('error', done);
      media.src=url;
    });
  } finally { URL.revokeObjectURL(url); }
  const hash = file.size<=128*1024*1024 && crypto.subtle
    ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())), b=>b.toString(16).padStart(2,'0')).join('')
    : undefined;
  return {info,cover,hash};
}
