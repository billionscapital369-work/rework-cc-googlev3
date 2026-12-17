package com.example.util

import java.nio.charset.StandardCharsets

/**
 * Pure-Kotlin ISO/IEC 18004 QR Code matrix generator (Byte mode, Error Correction Level M, Versions 1..10).
 * Produces genuinely scannable QR codes for Clinic UPI payment URIs and non-PII Appointment Booking References
 * with zero third-party dependency bloat.
 */
object QrCodeGenerator {

    data class QrMatrix(val size: Int, val modules: BooleanArray) {
        fun isDark(x: Int, y: Int): Boolean = modules[y * size + x]
    }

    // Level M capacities (max data bytes) and EC block structure for versions 1..10
    private data class VersionSpec(
        val version: Int,
        val totalCodewords: Int,
        val ecCodewordsPerBlock: Int,
        val numBlocks: Int,
        val alignmentCenters: IntArray,
    ) {
        val dataCodewords: Int get() = totalCodewords - ecCodewordsPerBlock * numBlocks
    }

    private val VERSION_SPECS = listOf(
        VersionSpec(1, 26, 10, 1, intArrayOf()),
        VersionSpec(2, 44, 16, 1, intArrayOf(6, 18)),
        VersionSpec(3, 70, 26, 1, intArrayOf(6, 22)),
        VersionSpec(4, 100, 18, 2, intArrayOf(6, 26)),
        VersionSpec(5, 134, 24, 2, intArrayOf(6, 30)),
        VersionSpec(6, 172, 16, 4, intArrayOf(6, 34)),
        VersionSpec(7, 196, 18, 4, intArrayOf(6, 22, 38)),
        VersionSpec(8, 242, 22, 4, intArrayOf(6, 24, 42)),
        VersionSpec(9, 292, 22, 5, intArrayOf(6, 26, 46)),
        VersionSpec(10, 346, 26, 5, intArrayOf(6, 28, 50)),
    )

    // Precomputed 15-bit format strings for EC Level M (00) + mask 0..7 (with BCH + XOR 0x5412)
    private val FORMAT_INFO_M = intArrayOf(
        0x5412, 0x5125, 0x5E7C, 0x5B4B, 0x45F9, 0x40CE, 0x4F97, 0x4AA0
    )

    // Precomputed 18-bit version info for versions 7..10
    private val VERSION_INFO = mapOf(
        7 to 0x07C94,
        8 to 0x085BC,
        9 to 0x09A99,
        10 to 0x0A4D3,
    )

    fun encode(text: String): QrMatrix {
        val payload = text.toByteArray(StandardCharsets.UTF_8)
        val spec = VERSION_SPECS.firstOrNull { candidate ->
            val countBits = if (candidate.version <= 9) 8 else 16
            val totalBits = 4 + countBits + payload.size * 8
            totalBits <= candidate.dataCodewords * 8
        } ?: VERSION_SPECS.last()

        val truncatedPayload = run {
            val countBits = if (spec.version <= 9) 8 else 16
            val maxBytes = (spec.dataCodewords * 8 - 4 - countBits) / 8
            if (payload.size <= maxBytes) payload else payload.copyOf(maxBytes)
        }

        val dataCodewords = buildDataCodewords(truncatedPayload, spec)
        val allCodewords = addErrorCorrectionAndInterleave(dataCodewords, spec)
        val size = spec.version * 4 + 17

        var bestMatrix: BooleanArray? = null
        var bestPenalty = Int.MAX_VALUE

        for (mask in 0..7) {
            val modules = BooleanArray(size * size)
            val isFunction = BooleanArray(size * size)
            drawFunctionPatterns(spec, size, modules, isFunction)
            drawCodewords(size, modules, isFunction, allCodewords)
            applyMask(size, modules, isFunction, mask)
            drawFormatBits(size, modules, FORMAT_INFO_M[mask])
            VERSION_INFO[spec.version]?.let { drawVersionBits(size, modules, it) }

            val penalty = computePenalty(size, modules)
            if (penalty < bestPenalty) {
                bestPenalty = penalty
                bestMatrix = modules
            }
        }
        return QrMatrix(size, bestMatrix ?: BooleanArray(size * size))
    }

    private fun buildDataCodewords(payload: ByteArray, spec: VersionSpec): ByteArray {
        val bits = ArrayList<Boolean>(spec.dataCodewords * 8)
        fun appendBits(value: Int, length: Int) {
            for (i in (length - 1) downTo 0) {
                bits.add(((value ushr i) and 1) != 0)
            }
        }
        // Mode indicator: Byte mode = 0100
        appendBits(0b0100, 4)
        val countBits = if (spec.version <= 9) 8 else 16
        appendBits(payload.size, countBits)
        for (b in payload) {
            appendBits(b.toInt() and 0xFF, 8)
        }
        val capacityBits = spec.dataCodewords * 8
        val terminator = minOf(4, capacityBits - bits.size)
        appendBits(0, terminator)
        while (bits.size % 8 != 0) bits.add(false)

        val result = ByteArray(spec.dataCodewords)
        var idx = 0
        var bitPos = 0
        while (bitPos < bits.size) {
            var byteVal = 0
            for (j in 0 until 8) {
                byteVal = (byteVal shl 1) or (if (bits[bitPos + j]) 1 else 0)
            }
            result[idx++] = byteVal.toByte()
            bitPos += 8
        }
        var padToggle = true
        while (idx < result.size) {
            result[idx++] = (if (padToggle) 0xEC else 0x11).toByte()
            padToggle = !padToggle
        }
        return result
    }

    private fun addErrorCorrectionAndInterleave(data: ByteArray, spec: VersionSpec): ByteArray {
        val numBlocks = spec.numBlocks
        val ecLen = spec.ecCodewordsPerBlock
        val shortBlockDataLen = spec.dataCodewords / numBlocks
        val numLongBlocks = spec.dataCodewords % numBlocks
        val numShortBlocks = numBlocks - numLongBlocks

        val rsDivisor = reedSolomonDivisor(ecLen)
        val dataBlocks = ArrayList<ByteArray>(numBlocks)
        val ecBlocks = ArrayList<ByteArray>(numBlocks)
        var offset = 0
        for (b in 0 until numBlocks) {
            val blockLen = shortBlockDataLen + if (b >= numShortBlocks) 1 else 0
            val slice = data.copyOfRange(offset, offset + blockLen)
            offset += blockLen
            dataBlocks.add(slice)
            ecBlocks.add(reedSolomonRemainder(slice, rsDivisor))
        }

        val out = ByteArray(spec.totalCodewords)
        var pos = 0
        val maxDataLen = shortBlockDataLen + if (numLongBlocks > 0) 1 else 0
        for (i in 0 until maxDataLen) {
            for (b in 0 until numBlocks) {
                if (i < dataBlocks[b].size) out[pos++] = dataBlocks[b][i]
            }
        }
        for (i in 0 until ecLen) {
            for (b in 0 until numBlocks) {
                out[pos++] = ecBlocks[b][i]
            }
        }
        return out
    }

    private fun reedSolomonDivisor(degree: Int): ByteArray {
        val result = ByteArray(degree)
        result[degree - 1] = 1
        var root = 1
        for (i in 0 until degree) {
            for (j in 0 until degree) {
                result[j] = gfMultiply(result[j].toInt() and 0xFF, root).toByte()
                if (j + 1 < degree) {
                    result[j] = ((result[j].toInt() and 0xFF) xor (result[j + 1].toInt() and 0xFF)).toByte()
                }
            }
            root = gfMultiply(root, 2)
        }
        return result
    }

    private fun reedSolomonRemainder(data: ByteArray, divisor: ByteArray): ByteArray {
        val rem = ByteArray(divisor.size)
        for (b in data) {
            val factor = (b.toInt() and 0xFF) xor (rem[0].toInt() and 0xFF)
            System.arraycopy(rem, 1, rem, 0, rem.size - 1)
            rem[rem.size - 1] = 0
            for (i in divisor.indices) {
                rem[i] = ((rem[i].toInt() and 0xFF) xor gfMultiply(divisor[i].toInt() and 0xFF, factor)).toByte()
            }
        }
        return rem
    }

    private fun gfMultiply(x: Int, y: Int): Int {
        var z = 0
        for (i in 7 downTo 0) {
            z = (z shl 1) xor ((z ushr 7) * 0x11D)
            z = z xor (((y ushr i) and 1) * x)
        }
        return z
    }

    private fun drawFunctionPatterns(
        spec: VersionSpec,
        size: Int,
        modules: BooleanArray,
        isFunction: BooleanArray,
    ) {
        fun setFunc(x: Int, y: Int, dark: Boolean) {
            if (x in 0 until size && y in 0 until size) {
                modules[y * size + x] = dark
                isFunction[y * size + x] = true
            }
        }

        // Timing patterns
        for (i in 0 until size) {
            setFunc(6, i, i % 2 == 0)
            setFunc(i, 6, i % 2 == 0)
        }

        // Finder patterns + separators
        fun drawFinder(cx: Int, cy: Int) {
            for (dy in -4..4) {
                for (dx in -4..4) {
                    val dist = maxOf(kotlin.math.abs(dx), kotlin.math.abs(dy))
                    val dark = dist != 2 && dist != 4
                    setFunc(cx + dx, cy + dy, dark)
                }
            }
        }
        drawFinder(3, 3)
        drawFinder(size - 4, 3)
        drawFinder(3, size - 4)

        // Alignment patterns
        val centers = spec.alignmentCenters
        for (i in centers.indices) {
            for (j in centers.indices) {
                val skip = (i == 0 && j == 0) ||
                    (i == 0 && j == centers.lastIndex) ||
                    (i == centers.lastIndex && j == 0)
                if (!skip) {
                    val cx = centers[i]
                    val cy = centers[j]
                    for (dy in -2..2) {
                        for (dx in -2..2) {
                            val dist = maxOf(kotlin.math.abs(dx), kotlin.math.abs(dy))
                            setFunc(cx + dx, cy + dy, dist != 1)
                        }
                    }
                }
            }
        }

        // Reserve format info areas + dark module
        for (i in 0..5) setFunc(8, i, false)
        setFunc(8, 7, false)
        setFunc(8, 8, false)
        setFunc(7, 8, false)
        for (i in 0..5) setFunc(5 - i, 8, false)
        for (i in 0..7) setFunc(size - 1 - i, 8, false)
        for (i in 0..6) setFunc(8, size - 7 + i, false)
        setFunc(8, size - 8, true)

        // Reserve version info areas if version >= 7
        if (spec.version >= 7) {
            for (i in 0 until 6) {
                for (j in 0 until 3) {
                    setFunc(size - 11 + j, i, false)
                    setFunc(i, size - 11 + j, false)
                }
            }
        }
    }

    private fun drawCodewords(
        size: Int,
        modules: BooleanArray,
        isFunction: BooleanArray,
        data: ByteArray,
    ) {
        var bitIndex = 0
        val totalBits = data.size * 8
        var right = size - 1
        while (right >= 1) {
            if (right == 6) right = 5
            for (vert in 0 until size) {
                for (j in 0..1) {
                    val x = right - j
                    val upward = ((right + 1) and 2) == 0
                    val y = if (upward) size - 1 - vert else vert
                    val idx = y * size + x
                    if (!isFunction[idx] && bitIndex < totalBits) {
                        val byteVal = data[bitIndex ushr 3].toInt() and 0xFF
                        modules[idx] = ((byteVal ushr (7 - (bitIndex and 7))) and 1) != 0
                        bitIndex++
                    }
                }
            }
            right -= 2
        }
    }

    private fun applyMask(size: Int, modules: BooleanArray, isFunction: BooleanArray, mask: Int) {
        for (y in 0 until size) {
            for (x in 0 until size) {
                val idx = y * size + x
                if (isFunction[idx]) continue
                val invert = when (mask) {
                    0 -> (x + y) % 2 == 0
                    1 -> y % 2 == 0
                    2 -> x % 3 == 0
                    3 -> (x + y) % 3 == 0
                    4 -> (x / 3 + y / 2) % 2 == 0
                    5 -> (x * y) % 2 + (x * y) % 3 == 0
                    6 -> ((x * y) % 2 + (x * y) % 3) % 2 == 0
                    7 -> ((x + y) % 2 + (x * y) % 3) % 2 == 0
                    else -> false
                }
                if (invert) modules[idx] = !modules[idx]
            }
        }
    }

    private fun drawFormatBits(size: Int, modules: BooleanArray, bits: Int) {
        fun bit(i: Int): Boolean = ((bits ushr i) and 1) != 0
        for (i in 0..5) modules[i * size + 8] = bit(i)
        modules[7 * size + 8] = bit(6)
        modules[8 * size + 8] = bit(7)
        modules[8 * size + 7] = bit(8)
        for (i in 9..14) modules[8 * size + (14 - i)] = bit(i)

        for (i in 0..7) modules[8 * size + (size - 1 - i)] = bit(i)
        for (i in 8..14) modules[(size - 15 + i) * size + 8] = bit(i)
        modules[(size - 8) * size + 8] = true
    }

    private fun drawVersionBits(size: Int, modules: BooleanArray, bits: Int) {
        for (i in 0 until 18) {
            val dark = ((bits ushr i) and 1) != 0
            val a = size - 11 + i % 3
            val b = i / 3
            modules[b * size + a] = dark
            modules[a * size + b] = dark
        }
    }

    private fun computePenalty(size: Int, modules: BooleanArray): Int {
        var penalty = 0
        for (y in 0 until size) {
            var runColor = modules[y * size]
            var runLen = 1
            for (x in 1 until size) {
                val c = modules[y * size + x]
                if (c == runColor) {
                    runLen++
                } else {
                    if (runLen >= 5) penalty += 3 + (runLen - 5)
                    runColor = c
                    runLen = 1
                }
            }
            if (runLen >= 5) penalty += 3 + (runLen - 5)
        }
        for (x in 0 until size) {
            var runColor = modules[x]
            var runLen = 1
            for (y in 1 until size) {
                val c = modules[y * size + x]
                if (c == runColor) {
                    runLen++
                } else {
                    if (runLen >= 5) penalty += 3 + (runLen - 5)
                    runColor = c
                    runLen = 1
                }
            }
            if (runLen >= 5) penalty += 3 + (runLen - 5)
        }
        for (y in 0 until size - 1) {
            for (x in 0 until size - 1) {
                val c = modules[y * size + x]
                if (c == modules[y * size + x + 1] &&
                    c == modules[(y + 1) * size + x] &&
                    c == modules[(y + 1) * size + x + 1]
                ) {
                    penalty += 3
                }
            }
        }
        return penalty
    }
}
