/**
 * Zero-dependency ISO/IEC 18004 QR Code Model 2 SVG Generator.
 * Supports UTF-8 Byte mode, ECC Level M, Versions 1–10 (up to 213 UTF-8 bytes),
 * Reed-Solomon error correction over GF(256), 8-mask penalty optimization,
 * and standard 4-module white quiet zone for instant iPhone/Android camera scanning.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QRCodeSVG = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  // Version 1..10 tables for ECC Level M
  // Each entry: [version, ecPerBlock, [[blockCount, dataCodewordsPerBlock], ...], alignCoords]
  const VERSION_SPECS = [
    null,
    { v: 1, ec: 10, groups: [[1, 16]], align: [] },
    { v: 2, ec: 16, groups: [[1, 28]], align: [6, 18] },
    { v: 3, ec: 26, groups: [[1, 44]], align: [6, 22] },
    { v: 4, ec: 18, groups: [[2, 32]], align: [6, 26] },
    { v: 5, ec: 24, groups: [[2, 43]], align: [6, 30] },
    { v: 6, ec: 16, groups: [[4, 27]], align: [6, 34] },
    { v: 7, ec: 18, groups: [[4, 31]], align: [6, 22, 38] },
    { v: 8, ec: 22, groups: [[2, 38], [2, 39]], align: [6, 24, 42] },
    { v: 9, ec: 22, groups: [[3, 36], [2, 37]], align: [6, 26, 46] },
    { v: 10, ec: 26, groups: [[4, 43], [1, 44]], align: [6, 28, 50] },
  ];

  // GF(256) log/exp tables with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecCount - 1; j++) {
        rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
      }
      rem[ecCount - 1] = gfMul(gen[ecCount], factor);
    }
    return rem;
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return bytes;
  }

  function totalDataCodewords(spec) {
    let sum = 0;
    for (const [count, dataLen] of spec.groups) sum += count * dataLen;
    return sum;
  }

  function selectVersion(byteLen) {
    for (let v = 1; v < VERSION_SPECS.length; v++) {
      const spec = VERSION_SPECS[v];
      const capBytes = totalDataCodewords(spec);
      const headerBits = 4 + (v <= 9 ? 8 : 16);
      const neededBits = headerBits + byteLen * 8;
      if (neededBits <= capBytes * 8) return spec;
    }
    throw new Error('QR payload exceeds supported Version 10 capacity');
  }

  function encodeDataCodewords(bytes, spec) {
    const capacityBytes = totalDataCodewords(spec);
    const capacityBits = capacityBytes * 8;
    const bits = [];

    function pushBits(val, len) {
      for (let i = len - 1; i >= 0; i--) {
        bits.push((val >>> i) & 1);
      }
    }

    // Mode indicator: Byte mode = 0100
    pushBits(0b0100, 4);
    // Character count indicator
    pushBits(bytes.length, spec.v <= 9 ? 8 : 16);
    // Payload bytes
    for (const b of bytes) pushBits(b, 8);
    // Terminator (up to 4 zero bits)
    const termLen = Math.min(4, capacityBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    // Pad to byte boundary
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
      codewords.push(byte);
    }

    // Pad codewords alternating 0xEC, 0x11
    let padToggle = 0;
    while (codewords.length < capacityBytes) {
      codewords.push(padToggle === 0 ? 0xec : 0x11);
      padToggle ^= 1;
    }

    return codewords;
  }

  function interleaveBlocks(dataCodewords, spec) {
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;

    for (const [count, dataLen] of spec.groups) {
      for (let b = 0; b < count; b++) {
        const block = dataCodewords.slice(offset, offset + dataLen);
        offset += dataLen;
        dataBlocks.push(block);
        ecBlocks.push(rsComputeRemainder(block, spec.ec));
      }
    }

    const result = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const block of dataBlocks) {
        if (i < block.length) result.push(block[i]);
      }
    }
    for (let i = 0; i < spec.ec; i++) {
      for (const ec of ecBlocks) {
        result.push(ec[i]);
      }
    }
    return result;
  }

  function computeFormatBits(ecLevelBits, maskPattern) {
    const data = (ecLevelBits << 3) | maskPattern;
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function computeVersionBits(version) {
    let rem = version << 12;
    for (let i = 17; i >= 12; i--) {
      if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
    }
    return (version << 12) | rem;
  }

  function buildBaseMatrix(spec) {
    const size = spec.v * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    function setFunc(r, c, dark) {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    }

    function drawFinder(top, left) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          const dark = dist !== 2 && dist !== 4;
          setFunc(r, c, dark);
        }
      }
    }

    function drawAlignment(centerR, centerC) {
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(centerR + dr, centerC + dc, dist !== 1);
        }
      }
    }

    // 3 Finder patterns + separators
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Alignment patterns (skip corners overlapping finders)
    const coords = spec.align;
    for (let i = 0; i < coords.length; i++) {
      for (let j = 0; j < coords.length; j++) {
        if (
          (i === 0 && j === 0) ||
          (i === 0 && j === coords.length - 1) ||
          (i === coords.length - 1 && j === 0)
        ) {
          continue;
        }
        drawAlignment(coords[i], coords[j]);
      }
    }

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
      if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
    }

    // Reserve format info modules & dark module
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        if (!isFunc[8][i]) setFunc(8, i, false);
        if (!isFunc[i][8]) setFunc(i, 8, false);
      }
    }
    for (let i = size - 8; i < size; i++) {
      if (!isFunc[8][i]) setFunc(8, i, false);
      if (!isFunc[i][8]) setFunc(i, 8, false);
    }
    setFunc(size - 8, 8, true); // Dark module

    // Version info for Version >= 7
    if (spec.v >= 7) {
      const verBits = computeVersionBits(spec.v);
      for (let i = 0; i < 18; i++) {
        const bit = ((verBits >>> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setFunc(b, a, bit);
        setFunc(a, b, bit);
      }
    }

    return { size, modules, isFunc };
  }

  function placeDataBits(base, finalCodewords) {
    const { size, modules, isFunc } = base;
    let bitIndex = 0;
    const totalBits = finalCodewords.length * 8;
    let upward = true;

    for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
      if (rightCol === 6) rightCol = 5; // Skip vertical timing column
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = rightCol - dx;
          if (isFunc[r][c]) continue;
          let dark = 0;
          if (bitIndex < totalBits) {
            dark = (finalCodewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
            bitIndex++;
          }
          modules[r][c] = dark;
        }
      }
      upward = !upward;
    }
  }

  function maskBit(pattern, r, c) {
    switch (pattern) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function writeFormatBits(modules, size, formatBits) {
    // Bit 14..0 placed per ISO/IEC 18004 Fig. 25
    const tlCoords = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (let i = 0; i < 15; i++) {
      const bit = (formatBits >>> (14 - i)) & 1;
      const [r, c] = tlCoords[i];
      modules[r][c] = bit;
    }
    // Bottom-left (bits 14..8)
    for (let i = 0; i < 7; i++) {
      const bit = (formatBits >>> (14 - i)) & 1;
      modules[size - 1 - i][8] = bit;
    }
    // Top-right (bits 7..0)
    for (let i = 0; i < 8; i++) {
      const bit = (formatBits >>> (7 - i)) & 1;
      modules[8][size - 8 + i] = bit;
    }
  }

  function evaluatePenalty(modules, size) {
    let penalty = 0;
    // Rule 1: 5+ consecutive same-color modules in row/col
    for (let r = 0; r < size; r++) {
      let runColor = modules[r][0];
      let runLen = 1;
      for (let c = 1; c < size; c++) {
        if (modules[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = modules[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (let c = 0; c < size; c++) {
      let runColor = modules[0][c];
      let runLen = 1;
      for (let r = 1; r < size; r++) {
        if (modules[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = modules[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }

    // Rule 2: 2x2 blocks of same color
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = modules[r][c];
        if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }

    // Rule 3: finder-like patterns 10111010000 or 00001011101
    const matchFinderLike = (arr) => {
      let hits = 0;
      for (let i = 0; i <= arr.length - 11; i++) {
        const a =
          arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 &&
          arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
          arr[i + 7] === 0 && arr[i + 8] === 0 && arr[i + 9] === 0 && arr[i + 10] === 0;
        const b =
          arr[i] === 0 && arr[i + 1] === 0 && arr[i + 2] === 0 && arr[i + 3] === 0 &&
          arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 && arr[i + 7] === 1 &&
          arr[i + 8] === 1 && arr[i + 9] === 0 && arr[i + 10] === 1;
        if (a || b) hits++;
      }
      return hits * 40;
    };
    for (let r = 0; r < size; r++) penalty += matchFinderLike(modules[r]);
    for (let c = 0; c < size; c++) {
      const col = new Uint8Array(size);
      for (let r = 0; r < size; r++) col[r] = modules[r][c];
      penalty += matchFinderLike(col);
    }

    // Rule 4: dark/light balance
    let darkCount = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) darkCount += modules[r][c];
    }
    const pct = (darkCount * 100) / (size * size);
    const k = Math.floor(Math.abs(pct - 50) / 5);
    penalty += k * 10;

    return penalty;
  }

  function createMatrix(text) {
    const bytes = utf8Bytes(String(text || ''));
    const spec = selectVersion(bytes.length);
    const dataCodewords = encodeDataCodewords(bytes, spec);
    const finalCodewords = interleaveBlocks(dataCodewords, spec);

    const base = buildBaseMatrix(spec);
    placeDataBits(base, finalCodewords);

    let bestMask = 0;
    let bestScore = Infinity;
    let bestModules = null;

    // ECC Level M format indicator bits = 0b00 (0)
    const EC_M_BITS = 0b00;

    for (let pattern = 0; pattern < 8; pattern++) {
      const candidate = base.modules.map((row) => new Uint8Array(row));
      for (let r = 0; r < base.size; r++) {
        for (let c = 0; c < base.size; c++) {
          if (!base.isFunc[r][c] && maskBit(pattern, r, c)) {
            candidate[r][c] ^= 1;
          }
        }
      }
      const fmt = computeFormatBits(EC_M_BITS, pattern);
      writeFormatBits(candidate, base.size, fmt);
      const score = evaluatePenalty(candidate, base.size);
      if (score < bestScore) {
        bestScore = score;
        bestMask = pattern;
        bestModules = candidate;
      }
    }

    return {
      version: spec.v,
      size: base.size,
      mask: bestMask,
      modules: bestModules,
    };
  }

  function toSVG(text, opts = {}) {
    const quietZone = typeof opts.quietZone === 'number' ? opts.quietZone : 4;
    const darkColor = opts.darkColor || '#0f172a';
    const lightColor = opts.lightColor || '#ffffff';
    const { size, modules } = createMatrix(text);
    const total = size + quietZone * 2;

    const pathParts = [];
    for (let r = 0; r < size; r++) {
      let c = 0;
      while (c < size) {
        if (modules[r][c] === 1) {
          const start = c;
          while (c < size && modules[r][c] === 1) c++;
          const len = c - start;
          pathParts.push(`M${start + quietZone},${r + quietZone}h${len}v1h-${len}z`);
        } else {
          c++;
        }
      }
    }

    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR Code">` +
      `<rect width="${total}" height="${total}" fill="${lightColor}"/>` +
      `<path d="${pathParts.join('')}" fill="${darkColor}"/>` +
      `</svg>`
    );
  }

  return {
    createMatrix,
    toSVG,
    // Exported for mathematical verification tests
    _internal: { rsComputeRemainder, computeFormatBits, computeVersionBits, GF_EXP, GF_LOG },
  };
});
