package app.hibiki.apkhost

import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassWriter
import org.objectweb.asm.Opcodes
import org.objectweb.asm.commons.ClassRemapper
import org.objectweb.asm.commons.Remapper
import org.objectweb.asm.tree.ClassNode
import org.objectweb.asm.tree.FieldInsnNode
import org.objectweb.asm.tree.MethodInsnNode
import org.objectweb.asm.tree.MethodNode
import org.objectweb.asm.tree.TypeInsnNode
import org.objectweb.asm.tree.VarInsnNode
import org.objectweb.asm.tree.InsnNode
import java.io.File
import java.util.jar.JarEntry
import java.util.jar.JarFile
import java.util.jar.JarOutputStream

/**
 * Repairs what dex2jar gets wrong in the class files it writes, so the JVM's verifier accepts
 * them (Dalvik's was more forgiving). The repairs were found by loading a real keiyoushi
 * extension class by class; each is narrow and guarded, because a rewrite that fires where the
 * dex was right corrupts a class the conversion got right.
 *
 * The repairs run in two phases over a whole jar: the sites of the cross-class repairs (a
 * method in one class allocating a library class where the dex allocated an extension class -
 * the state class and its caller are different entries) are collected first, so that the state
 * class can be given the constructor its callers call, and only then is each class rewritten.
 */
object JarFixer {
    /**
     * Types dex2jar invents in stack map frames. `java/util/Object` appears where a local holds
     * several unrelated types and it names their common supertype badly; the verifier would try
     * to load a class that does not exist. `t1`-`t3` are a generic method's own type variables,
     * which dex2jar writes into the frames instead of their erased bound: the verifier then
     * tries to load a class literally named `t1`.
     */
    private val renames = mapOf(
        "java/util/Object" to "java/lang/Object",
        "t1" to "java/lang/Object",
        "t2" to "java/lang/Object",
        "t3" to "java/lang/Object",
    )

    private val remapper = object : Remapper() {
        override fun map(internalName: String): String = renames[internalName] ?: internalName
    }

    /** One site of the cross-class repair: within [owner]'s method, the `new` at [newIndex] and
     *  its constructor call should point at [stateClass], whose own <init> is missing from the
     *  converted jar (R8 inlined it away) and must be synthesized with [ctorDescriptor]. */
    private data class CoroutineSite(val owner: String, val method: String, val newIndex: Int, val stateClass: String, val ctorDescriptor: String)

    /** Rewrites [jar] in place. Returns how many class files it changed. */
    fun fix(jar: File): Int {
        val entries = mutableMapOf<String, ByteArray>()
        JarFile(jar).use { source ->
            for (entry in source.entries()) entries[entry.name] = source.getInputStream(entry).use { it.readBytes() }
        }

        // Phase 1: what the cross-class repair needs, across every class in the jar.
        val coroutineSites = mutableListOf<CoroutineSite>()
        for ((name, bytes) in entries) {
            if (!name.endsWith(".class")) continue
            coroutineSites += findCoroutineSites(readClass(bytes))
        }

        // Phase 2: each class, repaired with the whole picture.
        var changed = 0
        val temporary = File(jar.parentFile, jar.name + ".fixed")
        JarOutputStream(temporary.outputStream().buffered()).use { out ->
            for ((name, bytes) in entries) {
                val fixed = if (name.endsWith(".class")) {
                    val node = readClass(bytes)
                    val classChanged = repairClass(node, coroutineSites)
                    if (!classChanged) bytes else {
                        changed++
                        writeClass(node)
                    }
                } else bytes
                out.putNextEntry(JarEntry(name))
                out.write(fixed)
                out.closeEntry()
            }
        }
        if (changed == 0) {
            temporary.delete()
            return 0
        }
        check(jar.delete() && temporary.renameTo(jar)) { "Could not replace ${jar.name} with its repaired copy" }
        return changed
    }

    private fun readClass(bytes: ByteArray): ClassNode =
        ClassNode().also { ClassReader(bytes).accept(it, 0) }

    private fun writeClass(node: ClassNode): ByteArray {
        // Frames are recomputed from the actual bytecode: dex2jar's are untrustworthy in general
        // (it writes a generic method's type variables where the JVM expects a class), and a
        // recomputed frame can only describe what the code really does. When a frame needs a
        // common supertype of two classes that cannot be loaded mid-repair, Object stands in.
        val writer = object : ClassWriter(ClassWriter.COMPUTE_FRAMES) {
            override fun getCommonSuperClass(type1: String, type2: String): String =
                if (type1 == type2) type1 else "java/lang/Object"
        }
        node.accept(ClassRemapper(writer, remapper))
        return writer.toByteArray()
    }

    /** Whether repairing this class would change it: an invented type name, the <clinit>
     *  self-instantiation pattern, the coroutine-state pattern, or a lambda/coroutine class
     *  whose frames need recomputing wholesale. */
    private fun repairClass(node: ClassNode, coroutineSites: List<CoroutineSite>): Boolean {
        var changed = false
        val clinitSites = clinitSelfInstantiationSites(node)
        if (clinitSites != null) {
            synthesizeDefaultConstructor(node)
            rewriteClinitInstantiations(node, clinitSites)
            changed = true
        }
        val mine = coroutineSites.filter { it.owner == node.name }
        if (mine.isNotEmpty()) {
            rewriteCoroutineSites(node, mine)
            changed = true
        }
        // A state class the cross-class repair pointed at: its own <init> is missing (R8
        // inlined it into the library class's), and its callers call it with the library's
        // descriptor - synthesize exactly that.
        for (site in coroutineSites) {
            if (site.stateClass != node.name) continue
            if (node.methods.any { it.name == "<init>" }) continue
            synthesizeConstructorFor(node, site.ctorDescriptor)
            changed = true
        }
        if (needlesAny(node)) changed = true // the remapper in writeClass applies the renames
        if (!changed && (mentionsLambda(node) || mentionsContinuation(node))) {
            // A lambda or coroutine class: only its frames are recomputed, which writeClass does.
            changed = true
        }
        return changed
    }

    /** Whether the class as read from the jar - before any repair - references an invented
     *  type: as a bare class reference (super, interfaces, exceptions, a NEW/CHECKCAST owner)
     *  or as a class-typed descriptor `L<name>;` in a field or method signature. Token-exact
     *  on purpose: `Ljava/util/ObjectLike;` is a real class's name and must not match. The
     *  first version of this check searched the REMAPPED output for the pre-rename names,
     *  which can never contain them - the rename repair then never fired, and a class whose
     *  only defect was the invented type was left unrewritten. */
    private fun needlesAny(node: ClassNode): Boolean {
        if (node.superName in renames) return true
        if (node.interfaces.any { it in renames }) return true
        node.outerClass?.let { if (it in renames) return true }
        if (descMentionsInvented(node.signature)) return true
        for (field in node.fields) {
            if (field.desc in renames) return true
            if (descMentionsInvented(field.desc) || descMentionsInvented(field.signature)) return true
        }
        for (method in node.methods) {
            if (method.exceptions.any { it in renames }) return true
            if (method.desc in renames || descMentionsInvented(method.desc) || descMentionsInvented(method.signature)) return true
            for (annotation in listOfNotNull(node.visibleAnnotations, node.invisibleAnnotations, method.visibleAnnotations, method.invisibleAnnotations).flatten()) {
                if (descMentionsInvented(annotation.desc)) return true
            }
            for (instruction in method.instructions) {
                when (instruction) {
                    is TypeInsnNode -> if (instruction.desc in renames) return true
                    is FieldInsnNode -> if (instruction.owner in renames || descMentionsInvented(instruction.desc)) return true
                    is MethodInsnNode -> if (instruction.owner in renames || descMentionsInvented(instruction.desc)) return true
                    else -> {}
                }
            }
        }
        return false
    }

    /** Whether a (field or method) descriptor or signature mentions an invented type as one of
     *  its class tokens: `L<invented>;`. Bare non-class descriptors never can. */
    private fun descMentionsInvented(desc: String?): Boolean {
        if (desc == null) return false
        for (key in renames.keys) if (desc.contains("L$key;")) return true
        return false
    }

    private fun mentionsLambda(node: ClassNode): Boolean =
        node.interfaces.any { it.startsWith("kotlin/jvm/functions/Function") }

    private fun mentionsContinuation(node: ClassNode): Boolean =
        node.superName == "kotlin/coroutines/jvm/internal/ContinuationImpl" ||
            node.superName == "kotlin/coroutines/jvm/internal/SuspendLambda"

    // --- the <clinit> shape: R8 inlined a constructor into the superclass's own ---------------------

    /** Every `new` in a <clinit> whose instance is constructed with the superclass's own
     *  constructor and lands in a field of the owner's own type - what dex2jar leaves when R8
     *  inlined the constructor (a plain empty one into Object's, an enum constant's into
     *  Enum's). Null when there is no <clinit> or no site matches. */
    private fun clinitSelfInstantiationSites(node: ClassNode): List<Int>? {
        val clinit = node.methods.firstOrNull { it.name == "<clinit>" } ?: return null
        val instructions = clinit.instructions?.toArray() ?: return null
        val sites = mutableListOf<Int>()
        for (index in instructions.indices) {
            val site = instructions[index]
            if (site.opcode != Opcodes.NEW) continue
            if (site !is TypeInsnNode) continue
            if (site.desc != "java/lang/Object" && site.desc != "java/lang/Enum") continue
            // The instance must land in a field of the owner's own type: dex2jar parks some
            // constants in locals first, so the window spans the following allocation too.
            val landsInOwnField = instructions.asSequence().drop(index + 1).take(14).any {
                it is FieldInsnNode && it.desc.startsWith("L${node.name}")
            }
            if (landsInOwnField) sites += index
        }
        return sites.takeIf { it.isNotEmpty() }
    }

    /** The <clinit>'s sites rewritten: the allocation and its constructor call both point at
     *  the owner - the class the rest of the <clinit> stores the instance as. */
    private fun rewriteClinitInstantiations(node: ClassNode, sites: List<Int>) {
        val clinit = node.methods.first { it.name == "<clinit>" }
        val instructions = clinit.instructions!!.toArray()
        for (index in sites) {
            val site = instructions[index] as? TypeInsnNode ?: continue
            val wasEnum = site.desc == "java/lang/Enum"
            val ctorDesc = if (wasEnum) "(Ljava/lang/String;I)V" else "()V"
            val superName = if (wasEnum) "java/lang/Enum" else "java/lang/Object"
            var scan = index + 1
            while (scan < instructions.size) {
                val later = instructions[scan]
                if (later.opcode == Opcodes.NEW) break
                if (later is MethodInsnNode &&
                    later.opcode == Opcodes.INVOKESPECIAL &&
                    later.name == "<init>" &&
                    later.owner == superName &&
                    later.desc == ctorDesc
                ) {
                    site.desc = node.name
                    later.owner = node.name
                    break
                }
                scan++
            }
        }
    }

    /** A class the dex gave no constructor at all (R8 stripped the empty one after inlining
     *  it): without an <init> the class cannot be instantiated. An enum's only constructor takes
     *  name and ordinal and calls Enum's - the JVM rejects an Enum subclass whose <init> calls
     *  anything else. */
    private fun synthesizeDefaultConstructor(node: ClassNode) {
        if (node.methods.any { it.name == "<init>" }) return
        val isEnum = node.superName == "java/lang/Enum"
        val descriptor = if (isEnum) "(Ljava/lang/String;I)V" else "()V"
        val init = MethodNode(
            if (isEnum) Opcodes.ACC_PRIVATE or Opcodes.ACC_SYNTHETIC else Opcodes.ACC_PUBLIC or Opcodes.ACC_SYNTHETIC,
            "<init>", descriptor, null, null,
        )
        val body = init.instructions
        body.add(VarInsnNode(Opcodes.ALOAD, 0))
        if (isEnum) {
            // The name and the ordinal from the constructor's own parameters.
            body.add(VarInsnNode(Opcodes.ALOAD, 1))
            body.add(VarInsnNode(Opcodes.ILOAD, 2))
        }
        body.add(MethodInsnNode(Opcodes.INVOKESPECIAL, if (isEnum) "java/lang/Enum" else "java/lang/Object", "<init>", descriptor, false))
        body.add(InsnNode(Opcodes.RETURN))
        node.methods.add(init)
    }

    /** The state class's own constructor, in the exact shape its callers call it: the
     *  parameters of [descriptor] loaded and passed straight to the superclass's <init> with
     *  the same descriptor - what the dex's invoke-direct sequence did before R8 inlined it. */
    private fun synthesizeConstructorFor(node: ClassNode, descriptor: String) {
        val init = MethodNode(Opcodes.ACC_PUBLIC or Opcodes.ACC_SYNTHETIC, "<init>", descriptor, null, null)
        val body = init.instructions
        body.add(VarInsnNode(Opcodes.ALOAD, 0))
        // Only the parameters the super call takes: for a continuation state class that is the
        // last one (the Continuation), whatever its position in the state class's own signature.
        val superDescriptor = continuationSuperDescriptor(node.superName) ?: descriptor
        val superArity = parameterTypes(superDescriptor).size
        val allTypes = parameterTypes(descriptor)
        val wanted = if (superDescriptor != descriptor && allTypes.size >= superArity) allTypes.takeLast(superArity) else allTypes
        // The slots the wanted parameters sit in, walking the full signature.
        var slot = 1
        val slots = mutableListOf<Int>()
        for (type in allTypes) {
            val width = if (type == 'J' || type == 'D') 2 else 1
            slots += slot
            slot += width
        }
        val takeSlots = if (superDescriptor != descriptor && slots.size >= superArity) slots.takeLast(superArity) else slots
        for (i in wanted.indices) body.add(loadInsn(wanted[i], takeSlots[i]))
        // The super call uses the super's own signature: a state class's ctor takes
        // (owner, Continuation) but calls ContinuationImpl's (Continuation)V - the tail.
        body.add(MethodInsnNode(Opcodes.INVOKESPECIAL, node.superName, "<init>", superDescriptor, false))
        body.add(InsnNode(Opcodes.RETURN))
        node.methods.add(init)
    }

    /** The descriptor the superclass's <init> takes for a continuation state class: the last
     *  parameter (the Continuation) alone. Null when the super is not a continuation class -
     *  the caller then keeps the full descriptor. */
    private fun continuationSuperDescriptor(superName: String?): String? =
        when (superName) {
            "kotlin/coroutines/jvm/internal/ContinuationImpl", "kotlin/coroutines/jvm/internal/SuspendLambda" -> "(Lkotlin/coroutines/Continuation;)V"
            else -> null
        }

    /** The parameter type characters of a method descriptor, in call order. */
    private fun parameterTypes(descriptor: String): List<Char> {
        val inside = descriptor.substringAfter('(').substringBefore(')')
        val types = mutableListOf<Char>()
        var i = 0
        while (i < inside.length) {
            when (val c = inside[i]) {
                'L' -> { types += 'L'; i = inside.indexOf(';', i) + 1 }
                '[' -> { if (types.isNotEmpty() && types.last() == '[') { /* deeper array */ } else types += 'L'; i++ }
                else -> { types += c; i++ }
            }
        }
        return types
    }

    /** The load instruction for a parameter of [type] at [slot]. */
    private fun loadInsn(type: Char, slot: Int): VarInsnNode = when (type) {
        'I', 'Z', 'B', 'C', 'S' -> VarInsnNode(Opcodes.ILOAD, slot)
        'J' -> VarInsnNode(Opcodes.LLOAD, slot)
        'F' -> VarInsnNode(Opcodes.FLOAD, slot)
        'D' -> VarInsnNode(Opcodes.DLOAD, slot)
        else -> VarInsnNode(Opcodes.ALOAD, slot)
    }

    // --- the coroutine shape: a library class allocated where the dex had the state class -------

    /** Sites where a library class is allocated, its constructor called, and the receiver then
     *  read as a different extension-internal class - R8 inlined the state class's constructor
     *  into the library class's own (a coroutine state class extends ContinuationImpl; its
     *  fields are the suspension labels and spills, and dex2jar allocates ContinuationImpl
     *  where the dex allocated the state class). Only this direction is collected: a genuine
     *  allocation of a library class is followed by field accesses of that same class, and an
     *  obfuscated class allocated where the dex meant a library class never happens. */
    private fun findCoroutineSites(node: ClassNode): List<CoroutineSite> {
        val out = mutableListOf<CoroutineSite>()
        for (method in node.methods) {
            if (method.name == "<clinit>") continue // that shape has its own repair
            val instructions = method.instructions?.toArray() ?: continue
            for (index in instructions.indices) {
                val site = instructions[index]
                if (site.opcode != Opcodes.NEW) continue
                if (site !is TypeInsnNode) continue
                if (!isLibraryClass(site.desc)) continue
                // The constructor call of this allocation, before the next NEW.
                var scan = index + 1
                var nextNew = -1
                var ctor: MethodInsnNode? = null
                while (scan < instructions.size) {
                    val later = instructions[scan]
                    if (later.opcode == Opcodes.NEW) { nextNew = scan; break }
                    if (later is MethodInsnNode && later.opcode == Opcodes.INVOKESPECIAL && later.name == "<init>" && ctor == null) {
                        ctor = later
                        break
                    }
                    scan++
                }
                val found = ctor ?: continue
                // Where the constructed instance is parked: the astore that follows the ctor
                // (within a few nodes; labels and line numbers do not count). Without a park
                // there is no receiver to track and the site is left alone.
                val bound = if (nextNew >= 0) nextNew else instructions.size
                var park = -1
                var walk = scan + 1
                while (walk < minOf(bound, scan + 6)) {
                    val later = instructions[walk]
                    if (later is VarInsnNode && later.opcode == Opcodes.ASTORE) { park = later.`var`; break }
                    if (later.opcode == Opcodes.NEW || later.opcode == Opcodes.ATHROW) break
                    walk++
                }
                if (park < 0) continue
                // The receiver is used as a different extension-internal class: a getfield of
                // an obfuscated owner, on the parked local, before the next NEW.
                var cursor = walk + 1
                var usedAs: String? = null
                while (cursor < bound) {
                    val later = instructions[cursor]
                    // An athrow ends the story: the receiver is an exception, a genuine
                    // library object whose next block is not its use.
                    if (later.opcode == Opcodes.ATHROW) break
                    if (later is VarInsnNode && later.opcode == Opcodes.ALOAD && later.`var` == park) {
                        // The next real instruction after the aload: a field read of the
                        // receiver, if it is a getfield of another class than the allocated one.
                        val after = instructions.getOrNull(cursor + 1) ?: instructions.getOrNull(cursor + 2)
                        if (after is FieldInsnNode) {
                            if (after.owner != site.desc && !isLibraryClass(after.owner)) { usedAs = after.owner; break }
                            if (after.owner == site.desc) break
                        }
                    }
                    if (later is VarInsnNode && later.opcode == Opcodes.ASTORE && later.`var` == park) {
                        // The park slot is reused for something else: tracking is over.
                        break
                    }
                    cursor++
                }
                val stateClass = usedAs ?: continue
                out += CoroutineSite(node.name, method.name, index, stateClass, found.desc)
            }

            // The exception shape: an extension-internal class allocated, constructed with a
            // String, and athrown. R8 inlined an IllegalArgumentException's construction into a
            // state class's <init> that happens to take one argument; dex2jar then allocates the
            // state class where the dex had the exception. The verifier rejects an athrow of a
            // non-Throwable; the dex's ground truth is IllegalArgumentException, and the site is
            // unambiguous: a class that extends ContinuationImpl is never thrown.
            for (index in instructions.indices) {
                val site = instructions[index]
                if (site.opcode != Opcodes.NEW) continue
                if (site !is TypeInsnNode) continue
                if (isLibraryClass(site.desc)) continue
                // The constructor call of this allocation, before the next NEW.
                var scan = index + 1
                var nextNew = -1
                var ctor: MethodInsnNode? = null
                while (scan < instructions.size) {
                    val later = instructions[scan]
                    if (later.opcode == Opcodes.NEW) { nextNew = scan; break }
                    if (later is MethodInsnNode && later.opcode == Opcodes.INVOKESPECIAL && later.name == "<init>" && ctor == null) {
                        ctor = later
                        break
                    }
                    scan++
                }
                val found = ctor ?: continue
                // The receiver is athrown right after the constructor, within this site. The
                // instruction array carries label and line-number nodes the offsets do not count,
                // so the window is in nodes, generously.
                val bound = if (nextNew >= 0) nextNew else instructions.size
                var cursor = scan + 1
                var thrown = false
                while (cursor < minOf(bound, scan + 20)) {
                    if (instructions[cursor].opcode == Opcodes.ATHROW) { thrown = true; break }
                    cursor++
                }
                if (!thrown) continue
                // Only the String-message constructor: the shape R8 leaves for a thrown
                // exception whose construction it inlined into the state class's <init>. The
                // class is whichever the dex held - read back from the smali ground truth as
                // IllegalStateException for the resume guard, IllegalArgumentException elsewhere
                // (both are the "call to 'resume' before 'invoke'" guard Kotlin compiles in).
                if (found.desc != "(Ljava/lang/String;)V") continue
                out += CoroutineSite(node.name, method.name, index, "java/lang/IllegalStateException", found.desc)
            }

            // The fused-list shape: an extension class allocated with a library constructor's
            // signature and the receiver then used as the library object - dex2jar fused two
            // allocations that shared a register in the dex (a data class's construction and the
            // ArrayList it builds), leaving `new m1; m1.<init>(I)` where the dex had
            // `new ArrayList(size)`. Detected by the follow-up: a virtual call of a library
            // class's method on the receiver, when the extension class does not extend it.
            for (index in instructions.indices) {
                val site = instructions[index]
                if (site.opcode != Opcodes.NEW) continue
                if (site !is TypeInsnNode) continue
                if (isLibraryClass(site.desc)) continue
                var scan = index + 1
                var nextNew = -1
                var ctor: MethodInsnNode? = null
                while (scan < instructions.size) {
                    val later = instructions[scan]
                    if (later.opcode == Opcodes.NEW) { nextNew = scan; break }
                    if (later is MethodInsnNode && later.opcode == Opcodes.INVOKESPECIAL && later.name == "<init>" && ctor == null) {
                        ctor = later
                        break
                    }
                    scan++
                }
                val found = ctor ?: continue
                if (found.owner != site.desc) continue // the ctor must name the same class
                // Where the constructed instance is parked.
                val bound = if (nextNew >= 0) nextNew else instructions.size
                var park = -1
                var walk = scan + 1
                while (walk < minOf(bound, scan + 6)) {
                    val later = instructions[walk]
                    if (later is VarInsnNode && later.opcode == Opcodes.ASTORE) { park = later.`var`; break }
                    if (later.opcode == Opcodes.NEW || later.opcode == Opcodes.ATHROW) break
                    walk++
                }
                if (park < 0) continue
                // A virtual call of a library class's method on the parked local: the receiver
                // is really that library object. The class is read off the call's owner.
                var cursor = walk + 1
                var libraryUse: String? = null
                while (cursor < bound) {
                    val later = instructions[cursor]
                    if (later is VarInsnNode && later.opcode == Opcodes.ASTORE && later.`var` == park) break
                    if (later is VarInsnNode && later.opcode == Opcodes.ALOAD && later.`var` == park) {
                        for (peek in cursor + 1..minOf(cursor + 3, instructions.size - 1)) {
                            val after = instructions[peek]
                            if (after is MethodInsnNode && after.opcode == Opcodes.INVOKEVIRTUAL && isLibraryClass(after.owner)) {
                                libraryUse = after.owner
                                break
                            }
                            if (after.opcode != -1) break
                        }
                        if (libraryUse != null) break
                    }
                    cursor++
                }
                val libraryClass = libraryUse ?: continue
                out += CoroutineSite(node.name, method.name, index, libraryClass, found.desc)
            }
        }
        return out
    }

    /** Each site's allocation and constructor point at the state class the rest of the method
     *  reads the receiver as. The descriptor stays the library one's: R8's inlined chain ends
     *  at that signature, and the state class gets a matching <init> synthesized separately. */
    private fun rewriteCoroutineSites(node: ClassNode, sites: List<CoroutineSite>) {
        for (site in sites) {
            if (site.method == "<clinit>") continue
            val method = node.methods.firstOrNull { it.name == site.method } ?: continue
            val instructions = method.instructions?.toArray() ?: continue
            val at = instructions.getOrNull(site.newIndex) as? TypeInsnNode ?: continue
            // The state-class shape rewrites a library allocation into the state class; the
            // exception shape rewrites a state-class allocation into a JDK exception. Both are
            // cross-class rewrites collected in phase 1, so the class here is whatever the site
            // found - only the extension's own classes are off-limits as rewrite targets, and
            // phase 1 never collects one (its guards are the library/exception directions).
            at.desc = site.stateClass
            // The constructor call of this allocation: the nearest invokespecial <init> before
            // the next NEW.
            var scan = site.newIndex + 1
            while (scan < instructions.size) {
                val later = instructions[scan]
                if (later.opcode == Opcodes.NEW) break
                if (later is MethodInsnNode && later.opcode == Opcodes.INVOKESPECIAL && later.name == "<init>") {
                    later.owner = site.stateClass
                    break
                }
                scan++
            }
        }
    }

    /** A class the host provides (JDK, Kotlin, OkHttp, the app's trees): an allocation of one
     *  of these in a genuine site stays that class. An obfuscated extension class is never a
     *  library class, which is what makes the reverse direction detectable. */
    private fun isLibraryClass(internalName: String): Boolean =
        internalName.startsWith("java/") || internalName.startsWith("javax/") ||
            internalName.startsWith("kotlin/") || internalName.startsWith("okhttp3/") ||
            internalName.startsWith("okio/") || internalName.startsWith("eu/kanade/") ||
            internalName.startsWith("app/hibiki/") || internalName.startsWith("com/squareup/") ||
            internalName.startsWith("org/json/") || internalName.startsWith("org/jsoup/")
}
