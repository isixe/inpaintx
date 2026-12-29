/**
 * Some upstream ONNX exports include intermediate `value_info` entries whose
 * tensor shape is an empty message. onnxruntime-web rejects those models even
 * though the entry is optional metadata. Strip only those entries from the
 * ModelProto graph; graph nodes, weights, inputs and outputs are untouched.
 */

interface Varint {
  value: number;
  next: number;
}

function readVarint(bytes: Uint8Array, pos: number, end: number): Varint {
  let value = 0;
  let shift = 0;
  for (;;) {
    if (pos >= end) throw new Error('Truncated ONNX varint');
    const byte = bytes[pos++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, next: pos };
    shift += 7;
    if (shift > 49) throw new Error('Invalid ONNX varint');
  }
}

function encodeVarint(value: number): Uint8Array {
  const out: number[] = [];
  let remaining = value;
  while (remaining >= 0x80) {
    out.push((remaining % 0x80) | 0x80);
    remaining = Math.floor(remaining / 0x80);
  }
  out.push(remaining);
  return Uint8Array.from(out);
}

function skipValue(bytes: Uint8Array, pos: number, end: number, wireType: number): number {
  switch (wireType) {
    case 0:
      return readVarint(bytes, pos, end).next;
    case 1:
      return pos + 8;
    case 2: {
      const length = readVarint(bytes, pos, end);
      return length.next + length.value;
    }
    case 5:
      return pos + 4;
    default:
      throw new Error(`Unsupported ONNX protobuf wire type ${wireType}`);
  }
}

/** TypeProto -> tensor_type -> empty shape message. */
function hasEmptyTensorShape(bytes: Uint8Array, start: number, end: number): boolean {
  let pos = start;
  let typeStart = -1;
  let typeEnd = -1;
  while (pos < end) {
    const key = readVarint(bytes, pos, end);
    const field = Math.floor(key.value / 8);
    const wire = key.value % 8;
    if (wire === 2) {
      const length = readVarint(bytes, key.next, end);
      const payloadStart = length.next;
      const payloadEnd = payloadStart + length.value;
      if (payloadEnd > end) return false;
      if (field === 2) {
        typeStart = payloadStart;
        typeEnd = payloadEnd;
      }
      pos = payloadEnd;
    } else {
      pos = skipValue(bytes, key.next, end, wire);
    }
  }
  if (typeStart < 0) return false;

  const findShot = (from: number, to: number, targetField: number): Varint | null => {
    let cursor = from;
    while (cursor < to) {
      const key = readVarint(bytes, cursor, to);
      const field = Math.floor(key.value / 8);
      const wire = key.value % 8;
      if (wire !== 2) {
        cursor = skipValue(bytes, key.next, to, wire);
        continue;
      }
      const length = readVarint(bytes, key.next, to);
      if (field === targetField) return length;
      cursor = length.next + length.value;
    }
    return null;
  };

  // TypeProto.tensor_type = 1; Tensor.shape = 2.
  const tensorLength = findShot(typeStart, typeEnd, 1);
  if (!tensorLength) return false;
  const tensorStart = tensorLength.next;
  const tensorEnd = tensorStart + tensorLength.value;
  const shapeLength = findShot(tensorStart, tensorEnd, 2);
  return shapeLength !== null && shapeLength.value === 0;
}

function stripGraphValueInfo(
  bytes: Uint8Array,
  start: number,
  end: number,
): Array<{ start: number; end: number }> {
  const removals: Array<{ start: number; end: number }> = [];
  let pos = start;
  while (pos < end) {
    const fieldStart = pos;
    const key = readVarint(bytes, pos, end);
    const field = Math.floor(key.value / 8);
    const wire = key.value % 8;
    if (wire === 2) {
      const length = readVarint(bytes, key.next, end);
      const payloadStart = length.next;
      const payloadEnd = payloadStart + length.value;
      if (payloadEnd > end) throw new Error('Truncated ONNX graph field');
      if (field === 13 && hasEmptyTensorShape(bytes, payloadStart, payloadEnd)) {
        removals.push({ start: fieldStart, end: payloadEnd });
      }
      pos = payloadEnd;
    } else {
      pos = skipValue(bytes, key.next, end, wire);
    }
  }
  return removals;
}

export function stripEmptyValueInfoShapes(buffer: ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(buffer);
  const end = bytes.length;
  let pos = 0;
  while (pos < end) {
    const keyStart = pos;
    const key = readVarint(bytes, pos, end);
    const field = Math.floor(key.value / 8);
    const wire = key.value % 8;
    if (wire !== 2) {
      pos = skipValue(bytes, key.next, end, wire);
      continue;
    }
    const length = readVarint(bytes, key.next, end);
    const graphStart = length.next;
    const graphEnd = graphStart + length.value;
    if (graphEnd > end) throw new Error('Truncated ONNX model');
    // ModelProto.graph = 7.
    if (field !== 7) {
      pos = graphEnd;
      continue;
    }

    const removals = stripGraphValueInfo(bytes, graphStart, graphEnd);
    if (removals.length === 0) return buffer;

    let removedBytes = 0;
    for (const range of removals) removedBytes += range.end - range.start;
    const newGraphLength = graphEnd - graphStart - removedBytes;
    const lengthBytes = encodeVarint(newGraphLength);
    const tagLength = key.next - keyStart;
    const tailStart = graphEnd;
    const out = new Uint8Array(
      keyStart + tagLength + lengthBytes.length + newGraphLength + (end - tailStart),
    );
    let write = 0;
    out.set(bytes.subarray(0, keyStart), write);
    write += keyStart;
    out.set(bytes.subarray(keyStart, key.next), write);
    write += tagLength;
    out.set(lengthBytes, write);
    write += lengthBytes.length;
    let cursor = graphStart;
    for (const range of removals) {
      if (range.start > cursor) {
        out.set(bytes.subarray(cursor, range.start), write);
        write += range.start - cursor;
      }
      cursor = range.end;
    }
    if (cursor < graphEnd) {
      out.set(bytes.subarray(cursor, graphEnd), write);
      write += graphEnd - cursor;
    }
    out.set(bytes.subarray(tailStart), write);
    return out.buffer;
  }
  return buffer;
}
