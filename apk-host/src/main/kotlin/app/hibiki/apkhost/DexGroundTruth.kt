package app.hibiki.apkhost

import java.io.File
import org.objectweb.asm.Opcodes
import org.objectweb.asm.tree.AbstractInsnNode
import org.objectweb.asm.tree.FieldInsnNode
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
            val smaliClass = file.relativeTo(dir).path.removeSuffix(".smali").replace(File.separatorChar, '/')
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

        // Member instructions, in order.
        for (i in insns.indices) {
            val insn = insns[i]
            val key = insnKey(insn) ?: continue
            if (insn is TypeInsnNode && insn.opcode == Opcodes.NEW) continue
            val match = truth.firstOrNull { it !in used && it.key() == key } ?: continue
            used += match
            result[i] = match to insn
        }

        // Allocations, through their consuming <init>.
        val jvmNews = insns.indices.filter { insns[it] is TypeInsnNode && (insns[it] as TypeInsnNode).opcode == Opcodes.NEW }
        val dexNews = truth.indices.filter { truth[it] is TypeRef && (truth[it] as TypeRef).kind == "new" }
        val jvmCtorDesc = jvmNews.associateWith { followingCtorDesc(insns, it) }
        val dexCtorDesc = dexNews.associateWith { followingCtorDescOfTruth(truth, it) }
        for (ji in jvmNews) {
            val free = dexNews.filter { truth[it] !in used }
            val chosen = free.firstOrNull { dexCtorDesc[it] != null && dexCtorDesc[it] == jvmCtorDesc[ji] }
                ?: free.firstOrNull { dexCtorDesc[it] == null && jvmCtorDesc[ji] == null }
                ?: continue
            used += truth[chosen]
            result[ji] = truth[chosen] to insns[ji]
        }
        return result.toList()
    }

    /** The descriptor of the constructor call that consumes the allocation at [from]: the next
     *  <init> call before any other allocation, on either side of the alignment. Null when the
     *  allocation has no constructor call in sight. */
    private fun followingCtorDesc(insns: List<AbstractInsnNode>, from: Int): String? {
        for (j in from + 1 until insns.size) {
            val later = insns[j]
            if (later is TypeInsnNode && later.opcode == Opcodes.NEW) return null
            if (later is MethodInsnNode && later.opcode == Opcodes.INVOKESPECIAL && later.name == "<init>") return later.desc
        }
        return null
    }

    private fun followingCtorDescOfTruth(truth: List<Ref>, from: Int): String? {
        for (j in from + 1 until truth.size) {
            val later = truth[j]
            if (later is TypeRef && later.kind == "new") return null
            if (later is Call && later.name == "<init>") return later.desc
        }
        return null
    }
}
