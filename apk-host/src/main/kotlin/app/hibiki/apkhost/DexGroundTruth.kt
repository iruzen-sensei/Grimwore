package app.hibiki.apkhost

import java.io.File
import org.objectweb.asm.Opcodes
import org.objectweb.asm.tree.AbstractInsnNode
import org.objectweb.asm.tree.FieldInsnNode
import org.objectweb.asm.tree.LabelNode
import org.objectweb.asm.tree.LdcInsnNode
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.TypeInsnNode

/**
 * The dex a jar was converted from, read as baksmali text: the ground truth for what every
 * reference in the converted classes should have been. dex2jar sometimes writes the WRONG owner
 * for a `new` or an invoke - always some other class that shares a register's dataflow (a real
 * AchyManga chapter: `new java/util/ArrayList` came out as `new m1`, `new okio/Buffer` as
 * `new z`), and no frame repair can fix an instruction that names the wrong class. This parses
 * each method's reference-carrying instructions in order so JarFixer can align them against the
 * converted code and put the original owner back where the conversion broke it.
 *
 * The smali dialect here is exactly what d2j-smali's Baksmali writes: one instruction per line,
 * the member as the last whitespace-separated token (`invoke-direct { v0 }, Lowner;->name(args)ret`,
 * `iget v0, v1, Lowner;->name:type`, `new-instance v0, Lowner;`), identifiers with non-ASCII or
 * '-' escaped as \uXXXX.
 */
object DexGroundTruth {
    sealed class Ref {
        abstract fun render(): String
        abstract fun key(): String
    }

    /** A type-carrying instruction; [kind] is the JVM mnemonic it should have become. */
    class TypeRef(val kind: String, val owner: String) : Ref() {
        override fun render() = "$kind $owner"
        override fun key() = kind
    }

    class Call(val owner: String, val name: String, val desc: String) : Ref() {
        override fun render() = "call $owner.$name $desc"
        override fun key() = "call:$name:$desc"
    }

    class FieldRef(val owner: String, val name: String, val desc: String) : Ref() {
        override fun render() = "field $owner.$name $desc"
        override fun key() = "field:$name:$desc"
    }

    /** key: "class/name+descriptor" -> that method's reference events in dex order. */
    fun parse(dir: File): Map<String, List<Ref>> {
        val out = mutableMapOf<String, MutableList<Ref>>()
        val files = dir.walkTopDown().filter { it.isFile && it.name.endsWith(".smali") }
        for (file in files) {
            // baksmali escapes every character a file name cannot carry as "-uXXXX" (a slash
            // becomes "-u002f", a dash itself "-u002d"): a packaged class like
            // eu/kanade/.../MangaDex lands in a file named eu-u002fkanade-....smali, flat in
            // the output directory. Decode the escapes, or every class with a package looks
            // unknown and its methods get no ground truth at all (a real MangaDex then kept a
            // `new` of the abstract Filter$Text that the dex never had).
            val smaliClass = unescapeBaksmaliName(file.relativeTo(dir).path.removeSuffix(".smali"))
            var currentKey: String? = null
            for (raw in file.readLines()) {
                val line = raw.trim()
                when {
                    line.startsWith(".method ") -> {
                        // ".method public static o(Lorg/jsoup/nodes/Document;)Lm1;" - the token
                        // containing "(" is the name+descriptor the JVM world also uses.
                        val token = line.split(Regex("\\s+")).firstOrNull { it.contains('(') } ?: continue
                        currentKey = "$smaliClass/$token"
                        out.getOrPut(currentKey!!) { mutableListOf() }
                    }
                    line.startsWith(".end method") -> currentKey = null
                    currentKey != null -> parseRef(line)?.let { out[currentKey]!!.add(it) }
                }
            }
        }
        return out
    }

    /** The ground truth for [apk]'s classes, or null when baksmali fails (the caller then repairs
     *  only with the heuristic families, as it always has). */
    fun read(apk: File, workDir: File): Map<String, List<Ref>>? {
        val dir = File(workDir, "baksmali")
        dir.deleteRecursively()
        return try {
            com.googlecode.d2j.smali.Baksmali.from(apk).to(dir)
            parse(dir)
        } catch (error: Throwable) {
            null
        } finally {
            dir.deleteRecursively()
        }
    }

    private fun parseRef(line: String): Ref? {
        val token = line.split(Regex("\\s+")).lastOrNull()?.unescape() ?: return null
        return when {
            line.startsWith("new-instance ") -> TypeRef("new", owner(token))
            line.startsWith("check-cast ") -> TypeRef("cast", owner(token))
            line.startsWith("instance-of ") -> TypeRef("instanceof", owner(token))
            line.startsWith("const-class ") -> TypeRef("class", owner(token))
            line.startsWith("new-array ") || line.startsWith("filled-new-array") ->
                TypeRef("anewarray", arrayOwner(token) ?: return null)
            line.startsWith("invoke-") -> {
                if ("->" !in token) return null
                val rest = token.substringAfter("->")
                Call(owner(token.substringBefore("->")), rest.substringBefore('('), "(" + rest.substringAfter('('))
            }
            line.startsWith("iget-") || line.startsWith("iput-") ||
                line.startsWith("sget-") || line.startsWith("sput-") -> {
                if ("->" !in token) return null
                val rest = token.substringAfter("->")
                FieldRef(owner(token.substringBefore("->")), rest.substringBefore(':'), rest.substringAfter(':'))
            }
            else -> null
        }
    }

    /** Decodes baksmali's "-uXXXX" file-name escapes back into the class name it stands for. */
    private fun unescapeBaksmaliName(name: String): String {
        val out = StringBuilder(name.length)
        var i = 0
        while (i < name.length) {
            if (name.startsWith("-u", i) && i + 6 <= name.length) {
                val code = name.substring(i + 2, i + 6).toIntOrNull(16)
                if (code != null) {
                    out.append(code.toChar())
                    i += 6
                    continue
                }
            }
            out.append(name[i])
            i++
        }
        return out.toString().replace(File.separatorChar, '/')
    }

    /** `[Ltype;` -> `type`; a primitive array carries no class reference. */
    private fun arrayOwner(type: String): String? {
        val oneDim = type.removePrefix("[")
        return if (oneDim.startsWith("L")) owner(oneDim) else null
    }

    private fun owner(type: String) =
        type.removePrefix("L").removeSuffix(";").replace('.', '/')

    /** baksmali escapes non-ASCII (and '-') in identifiers as \\uXXXX. */
    private fun String.unescape(): String =
        Regex("\\\\u([0-9a-fA-F]{4})").replace(this) { it.groupValues[1].toInt(16).toChar().toString() }

    // --- aligning the dex's events against the converted code --------------------------------------

    /** The owner-agnostic identity of an instruction: kind+name+descriptor for members, just the
     *  kind for types (the type itself is what the conversion corrupts, so it cannot be a key). */
    fun insnKey(insn: AbstractInsnNode): String? = when (insn) {
        is MethodInsnNode -> "call:${insn.name}:${insn.desc}"
        is FieldInsnNode -> "field:${insn.name}:${insn.desc}"
        is TypeInsnNode -> when (insn.opcode) {
            Opcodes.NEW -> "new"
            Opcodes.CHECKCAST -> "cast"
            Opcodes.INSTANCEOF -> "instanceof"
            Opcodes.ANEWARRAY -> "anewarray"
            else -> null
        }
        is LdcInsnNode -> if (insn.cst is org.objectweb.asm.Type) "class" else null
        else -> null
    }

    fun refKey(ref: Ref): String = ref.key()

    /** Greedy left-to-right alignment of [truth] against the method's reference instructions:
     *  each member instruction pairs with the next not-yet-used dex event of the same key.
     *  `new` allocations are the exception: the converter moves allocations around (an R8'd
     *  chapter's h1-allocation sinks below the g1 one), so pairing them by order repairs the
     *  wrong one. An allocation is identified by the constructor call that consumes it - its
     *  descriptor is a stable key even when the call's OWNER is what got corrupted - and only
     *  allocations with no constructor call at all (athrow-only sites) fall back to order. */
    fun align(truth: List<Ref>, insns: List<AbstractInsnNode>): List<Pair<Ref, AbstractInsnNode>?> {
        val used = HashSet<Ref>()
        val result = arrayOfNulls<Pair<Ref, AbstractInsnNode>>(insns.size)

        // Member instructions, in order. Also remembered by instruction: allocations pair
        // through their constructor call below, and the ctor call is a member that has just
        // been paired here.
        val pairOf = mutableMapOf<AbstractInsnNode, Ref>()
        for (i in insns.indices) {
            val insn = insns[i]
            val key = insnKey(insn) ?: continue
            if (insn is TypeInsnNode && insn.opcode == Opcodes.NEW) continue
            val match = truth.firstOrNull { it !in used && it.key() == key } ?: continue
            used += match
            result[i] = match to insn
            pairOf[insn] = match
        }

        // Allocations, through their consuming <init> - and the <init> through its OWN pair
        // from above: two interleaved allocations can share one ctor signature (a real
        // IOException built beside the StringBuilder that formats its message - R8 orders them
        // new IAE, new SB, ..., IAE.<init>), and pairing by signature alone swaps them. The
        // ctor CALLS pair by order with everything else, so the allocation whose ctor call
        // pairs with a given dex ctor call is the dex allocation that feeds that dex call.
        val jvmNews = insns.indices.filter { insns[it] is TypeInsnNode && (insns[it] as TypeInsnNode).opcode == Opcodes.NEW }
        val dexNews = truth.indices.filter { truth[it] is TypeRef && (truth[it] as TypeRef).kind == "new" }
        val dexNewOfCtor = mutableMapOf<Int, Int>() // dex ctor-call event index -> the dex NEW feeding it
        for (di in dexNews) {
            val ctor = followingCtorIndexOfTruth(truth, di) ?: continue
            if (ctor !in dexNewOfCtor) dexNewOfCtor[ctor] = di
        }
        for (ji in jvmNews) {
            if (result[ji] != null) continue
            val jvmCtor = followingCtorInsn(insns, ji)
            val dexCtor = jvmCtor?.let { pairOf[it] as? Call }
            var chosen: Int? = null
            if (dexCtor != null) {
                val ctorIndex = truth.indexOf(dexCtor)
                if (ctorIndex >= 0) chosen = dexNewOfCtor[ctorIndex]
            }
            if (chosen == null) {
                // No ctor in sight (or the call did not pair): same-signature-first among the
                // unused dex allocations, then the ctor-less ones in order.
                val free = dexNews.filter { truth[it] !in used }
                val jvmDesc = jvmCtor?.desc
                chosen = free.firstOrNull { dexCtorDescOf(truth, it) == jvmDesc && jvmDesc != null }
                    ?: free.firstOrNull { dexCtorDescOf(truth, it) == null && jvmDesc == null }
            }
            if (chosen == null) continue
            used += truth[chosen]
            result[ji] = truth[chosen] to insns[ji]
        }
        return result.toList()
    }

    /** The dex event index of the constructor call an allocation at [from] is consumed by:
     *  construction is straight-line, so the allocation's own ctor is the next <init> that is
     *  not itself consumed by a nested (interleaved) allocation - a new-instance inside the
     *  argument window pairs with its OWN ctor, not ours. Branches end the search. */
    private fun followingCtorIndexOfTruth(truth: List<Ref>, from: Int): Int? {
        var depth = 1
        for (j in from + 1 until truth.size) {
            val later = truth[j]
            if (later is TypeRef && later.kind == "new") depth++
            if (later is Call && later.name == "<init>") {
                if (depth == 1) return j
                depth--
            }
        }
        return null
    }

    /** The instruction that consumes an allocation: its <init> call. Interleaved allocations
     *  each close with their own ctor, so the search tracks how many allocations are open and
     *  returns the ctor that closes ours; a branch (a label) ends it - a construction never
     *  spans control flow. */
    private fun followingCtorInsn(insns: List<AbstractInsnNode>, from: Int): MethodInsnNode? {
        var depth = 1
        var hops = 0
        for (j in from + 1 until insns.size) {
            if (hops++ > 400) return null
            val later = insns[j]
            if (later is LabelNode) return null
            if (later is TypeInsnNode && later.opcode == Opcodes.NEW) depth++
            if (later is MethodInsnNode && later.opcode == Opcodes.INVOKESPECIAL && later.name == "<init>") {
                if (depth == 1) return later
                depth--
            }
        }
        return null
    }

    /** The descriptor an allocation's consuming ctor call takes, or null (used by the fallback). */
    private fun dexCtorDescOf(truth: List<Ref>, from: Int): String? {
        val ctor = followingCtorIndexOfTruth(truth, from) ?: return null
        return (truth[ctor] as Call).desc
    }


}
