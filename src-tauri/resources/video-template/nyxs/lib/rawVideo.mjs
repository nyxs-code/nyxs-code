// Pictures without compressing, each with its own time, as ffmpeg reads them from a pipe: the bundled
// ffmpeg has no raw video format with times, but a Matroska file can hold exactly that.

const MICROSECOND = 1000;
/** Matroska's block times are 16 bits: a new cluster well before they run out. */
const CLUSTER_US = 30_000;

const size = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  b[0] |= 0x01;
  return b;
};
const UNKNOWN = Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
const el = (id, body) => {
  const name = Buffer.from(id.toString(16), "hex");
  return Buffer.concat([name, size(body.length), body]);
};
const uint = (id, v) => {
  let hex = BigInt(v).toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  return el(id, Buffer.from(hex, "hex"));
};
const text = (id, v) => el(id, Buffer.from(v, "latin1"));
const open = (id) => Buffer.concat([Buffer.from(id.toString(16), "hex"), UNKNOWN]);

/** What goes before the first picture: 4:2:0, 8 bits. */
export function rawHeader(width, height) {
  const head = el(0x1a45dfa3, Buffer.concat([uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), text(0x4282, "matroska"), uint(0x4287, 4), uint(0x4285, 2)]));
  const info = el(0x1549a966, Buffer.concat([uint(0x2ad7b1, MICROSECOND), text(0x4d80, "nyxs"), text(0x5741, "nyxs")]));
  const video = el(0xe0, Buffer.concat([uint(0xb0, width), uint(0xba, height), text(0x2eb524, "I420")]));
  const track = el(0xae, Buffer.concat([uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), uint(0x9c, 0), text(0x86, "V_UNCOMPRESSED"), video]));
  return Buffer.concat([head, open(0x18538067), info, el(0x1654ae6b, track)]);
}

/** Gives each picture, in order, what goes before its bytes. Times in seconds. */
export function rawPictures() {
  let cluster = null;
  return (secs, bytes) => {
    const at = Math.round(secs * 1e6);
    const parts = [];
    if (cluster === null || at - cluster > CLUSTER_US) {
      cluster = at;
      parts.push(open(0x1f43b675), uint(0xe7, at));
    }
    const block = Buffer.alloc(4);
    block[0] = 0x81;
    block.writeInt16BE(at - cluster, 1);
    block[3] = 0x80;
    parts.push(Buffer.from([0xa3]), size(block.length + bytes), block);
    return Buffer.concat(parts);
  };
}
