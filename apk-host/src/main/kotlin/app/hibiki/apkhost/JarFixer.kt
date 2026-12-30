package app.hibiki.apkhost

import org.objectweb.asm.ClassReader
import org.objectweb.asm.ClassWriter
import org.objectweb.asm.Opcodes
import org.objectweb.asm.commons.ClassRemapper
import org.objectweb.asm.commons.Remapper
import org.objectweb.asm.tree.AbstractInsnNode
import org.objectweb.asm.tree.ClassNode
import org.objectweb.asm.tree.LabelNode
import org.objectweb.asm.tree.JumpInsnNode
import org.objectweb.asm.tree.LdcInsnNode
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

/** [org.objectweb.asm.tree.analysis.SimpleVerifier], plus the receiver check the JVM's own
 *  verifier applies and ASM's does not: an instance call or field access on a value whose
 *  dataflow type is not a subtype of the member's owner. That is exactly the "Bad type on
 *  operand stack" the JVM reports - with the instruction, which is what the repair needs. */
internal class StrictReceiverVerifier(
    currentClass: org.objectweb.asm.Type,
    superClass: org.objectweb.asm.Type,
    interfaces: List<org.objectweb.asm.Type>,
    isInterface: Boolean,
) : org.objectweb.asm.tree.analysis.SimpleVerifier(currentClass, superClass, interfaces, isInterface) {

    private fun checkReceiver(insn: AbstractInsnNode, receiver: org.objectweb.asm.tree.analysis.BasicValue, owner: String) {
        val expected = newValue(org.objectweb.asm.Type.getObjectType(owner))
        if (receiver != org.objectweb.asm.tree.analysis.BasicValue.UNINITIALIZED_VALUE &&
            !isSubTypeOf(receiver, expected)
        ) {
            throw org.objectweb.asm.tree.analysis.AnalyzerException(
                insn, "Bad type on operand stack: $receiver is not a $owner", receiver, expected)
        }
    }

    override fun naryOperation(
        insn: AbstractInsnNode,
        values: MutableList<out org.objectweb.asm.tree.analysis.BasicValue>,
    ): org.objectweb.asm.tree.analysis.BasicValue {
        if (insn is MethodInsnNode && insn.opcode != Opcodes.INVOKESTATIC && values.isNotEmpty()) {
            checkReceiver(insn, values[0], insn.owner)
        }
        return super.naryOperation(insn, values)
    }

    override fun unaryOperation(
        insn: AbstractInsnNode,
        value: org.objectweb.asm.tree.analysis.BasicValue,
    ): org.objectweb.asm.tree.analysis.BasicValue {
        if (insn is FieldInsnNode && insn.opcode == Opcodes.GETFIELD) checkReceiver(insn, value, insn.owner)
        return super.unaryOperation(insn, value)
    }

    override fun binaryOperation(
        insn: AbstractInsnNode,
        value1: org.objectweb.asm.tree.analysis.BasicValue,
        value2: org.objectweb.asm.tree.analysis.BasicValue,
    ): org.objectweb.asm.tree.analysis.BasicValue {
        if (insn is FieldInsnNode && insn.opcode == Opcodes.PUTFIELD) checkReceiver(insn, value1, insn.owner)
        return super.binaryOperation(insn, value1, value2)
    }
}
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

    /** One site of the cross-class repair: within [owner]'s method, the `new` at [newIndex] and
     *  its constructor call should point at [stateClass], whose own <init> is missing from the
     *  converted jar (R8 inlined it away) and must be synthesized with [ctorDescriptor]. */
    private data class CoroutineSite(val owner: String, val method: String, val newIndex: Int, val stateClass: String, val ctorDescriptor: String)

    /** Rewrites [jar] in place, using [apk] (the dex it was converted from) as the ground truth
     *  for what every reference should name. Returns how many class files it changed. Without
     *  [apk] - a test's synthetic jar - only the heuristic repairs run. */
    fun fix(jar: File, apk: File? = null): Int {
        val entries = mutableMapOf<String, ByteArray>()
        JarFile(jar).use { source ->
            for (entry in source.entries()) entries[entry.name] = source.getInputStream(entry).use { it.readBytes() }
        }

        // Every class in the jar up front: the repairs need each other's members, and the invented
        // name renames must not touch a class that exists here for real (keiyoushi extensions
        // really do have classes named t1 - renaming those to Object is what broke them).
        val jarClasses = LinkedHashMap<String, ClassNode>()
        for ((name, bytes) in entries) {
            if (!name.endsWith(".class")) continue
            val node = readClass(bytes)
            jarClasses[node.name] = node
        }
        val effectiveRenames = renames.filterKeys { it !in jarClasses.keys }
        val truth = apk?.let { DexGroundTruth.read(it, jar.parentFile) }

        val pendingCtors = mutableListOf<Pair<String, String>>() // class -> the <init> descriptor its callers call

        // Phase 1a: with the dex in hand, put back what the conversion broke, instruction by
        // instruction (see repairWithTruth). This subsumes the heuristic families below.
        var changedClasses = mutableSetOf<String>()
        if (truth != null) {
            for ((name, node) in jarClasses) {
                if (repairWithTruth(node, truth, jarClasses, pendingCtors)) changedClasses += name
            }
            // Constructors the repairs point callers at but no class has: chain to the
            // superclass, in the exact shape the call site passes. The synthesized ctor's own
            // super() call must resolve too - when the superclass is also a jar class missing
            // that ctor, it is queued as well, until the chain closes (R8 inlined a whole
            // little hierarchy's empty ctors away: j extends t1, both without ()V).
            val queue = java.util.ArrayDeque(pendingCtors.distinct())
            val done = mutableSetOf<Pair<String, String>>()
            while (queue.isNotEmpty()) {
                val (className, ctorDescriptor) = queue.removeFirst()
                if (!done.add(className to ctorDescriptor)) continue
                val node = jarClasses[className] ?: continue
                if (node.methods.any { it.name == "<init>" && it.desc == ctorDescriptor }) continue
                synthesizeChainingConstructor(node, ctorDescriptor)
                changedClasses += className
                val superName = node.superName
                if (superName != null && superName in jarClasses &&
                    jarClasses[superName]!!.methods.none { it.name == "<init>" && it.desc == ctorDescriptor }
                ) {
                    queue.add(superName to ctorDescriptor)
                }
            }
        } else {
            // Phase 1b: the heuristic families, as they ran before the dex ground truth existed.
            val coroutineSites = mutableListOf<CoroutineSite>()
            for (node in jarClasses.values) coroutineSites += findCoroutineSites(node)

            // Phase 2: each class, repaired with the whole picture.
            for ((name, node) in jarClasses) {
                val fixed = repairClass(node, coroutineSites)
                if (fixed) changedClasses += name
            }
        }

        // Phase 3: what the JVM's own dataflow rules still reject after the reference repairs -
        // a receiver that arrived through a register R8 shared between unrelated types, merged
        // to Object, and is then used as a specific class. The dex had per-path types for that
        // register, so on the paths that reach the call the value IS that class: a checkcast of
        // the receiver is what the JVM form of the same code needs (and the cast cannot fail,
        // for the same reason the dex call was valid). ASM's analyzer finds the sites; its own
        // failure is exactly the JVM verifier's complaint.
        val jarBytes = mutableMapOf<String, ByteArray>()
        for ((name, bytes) in entries) {
            val node = jarClasses[name.removeSuffix(".class")]
            jarBytes[name] = if (node != null && node.name + ".class" == name && changedClasses.contains(node.name)) {
                writeClass(node, effectiveRenames)
            } else bytes
        }
        // Every class goes through the verifier-driven cast pass, repaired or not: the
        // reference repairs and the fused-register cast repair are independent families, and a
        // class that needed no reference repair can still carry a receiver the converter left
        // typed as Object (a live AchyManga search proved it - the class loaded fine until the
        // call, then failed verification). The pass runs off the startup path now (ApkHost's
        // warmup), so its cost is a one-time, cached conversion, not a start.
        insertMissingCasts(jarClasses, jarBytes, effectiveRenames) { className -> changedClasses += className }

        var changed = 0
        val temporary = File(jar.parentFile, jar.name + ".fixed")
        JarOutputStream(temporary.outputStream().buffered()).use { out ->
            for ((name, bytes) in jarBytes) {
                val isClass = name.endsWith(".class")
                if (isClass && changedClasses.contains(name.removeSuffix(".class"))) changed++
                out.putNextEntry(JarEntry(name))
                out.write(bytes)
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

    /** Distinct (class, descriptor) pairs, preserving first-seen order. */
    private fun pendingCtos(pending: List<Pair<String, String>>): List<Pair<String, String>> =
        pending.distinctBy { it }

    // --- the dex-ground-truth repair ----------------------------------------------------------------

    /** Puts back, in every method of [node] that the dex has on record: the `new`'s real class
     *  (dex2jar sometimes writes the class of the constructor CALL - or of a dataflow sibling -
     *  over the allocation: `new ArrayList` came out as `new m1`), and the owner of any member
     *  the converted code calls on a class that does not have it (`Object.h(Request)`, a
     *  `z.<init>()V` that is really okio/Buffer's). Only broken members are touched: an owner
     *  the converter changed on purpose (issue #70's super-constructor form) resolves and is
     *  left alone. */
    private fun repairWithTruth(
        node: ClassNode,
        truth: Map<String, List<DexGroundTruth.Ref>>,
        jarClasses: Map<String, ClassNode>,
        pendingCtors: MutableList<Pair<String, String>>,
    ): Boolean {
        var changed = false
        val hostLoads = mutableMapOf<String, Boolean>()
        fun dexClassIsReal(owner: String): Boolean =
            owner in jarClasses || hostLoads.getOrPut(owner) {
                try { Class.forName(owner.replace('/', '.'), false, javaClass.classLoader); true }
                catch (error: Throwable) { false }
            }
        for (method in node.methods) {
            val dexEvents = truth["${node.name}/${method.name}${method.desc}"] ?: continue
            val insns = method.instructions ?: continue
            val refInsns = insns.filter { DexGroundTruth.insnKey(it) != null }
            val pairs = DexGroundTruth.align(dexEvents, refInsns)
            for (i in pairs.indices) {
                val (dexRef, insn) = pairs[i] ?: continue
                when (insn) {
                    is TypeInsnNode -> if (insn.opcode == Opcodes.NEW) {
                        val dexOwner = (dexRef as DexGroundTruth.TypeRef).owner
                        if (insn.desc != dexOwner && dexClassIsReal(dexOwner)) {
                            val before = insn.desc
                            insn.desc = dexOwner
                            rewritePairedCtor(insn, before, dexOwner, pendingCtors, jarClasses)
                            changed = true
                        }
                    }
                    is MethodInsnNode -> {
                        val dexOwner = (dexRef as DexGroundTruth.Call).owner
                        if (insn.owner != dexOwner &&
                            !memberResolves(insn.owner, insn.name, insn.desc, jarClasses)
                        ) {
                            // A constructor call names the class of the allocation it
                            // initializes (the JVM's own rule), not the class the dex's
                            // invoke-direct happened to reference - R8 points those at the
                            // base class, which Dalvik accepts and the JVM rejects.
                            if (insn.opcode == Opcodes.INVOKESPECIAL && insn.name == "<init>") {
                                val initializer = feedingNew(insn)?.desc ?: dexOwner
                                if (insn.owner != initializer) {
                                    insn.owner = initializer
                                    changed = true
                                }
                                if (!memberResolves(initializer, insn.name, insn.desc, jarClasses)) {
                                    pendingCtors += initializer to insn.desc
                                }
                            } else {
                                insn.owner = dexOwner
                                changed = true
                            }
                        }
                    }
                    is FieldInsnNode -> {
                        val dexOwner = (dexRef as DexGroundTruth.FieldRef).owner
                        if (insn.owner != dexOwner && !fieldResolves(insn.owner, insn.name, insn.desc, jarClasses)) {
                            insn.owner = dexOwner
                            changed = true
                        }
                    }
                    else -> {}
                }
            }
        }
        // Methods the dex does not have at all - dex2jar synthesizes a default <init> for a class
        // the dex left constructor-less, and that synthesized super() names whatever the dex's
        // R8 left behind: often a constructor it inlined away (t1.<init>()V with t1 carrying
        // only (B)V). No ground truth exists for a method the dex never had; the missing ctor
        // is synthesized on its owner instead, which is exactly what R8 had inlined there.
        for (method in node.methods) {
            if (truth.containsKey("${node.name}/${method.name}${method.desc}")) continue
            val insns = method.instructions ?: continue
            for (insn in insns) {
                if (insn !is MethodInsnNode || insn.opcode != Opcodes.INVOKESPECIAL || insn.name != "<init>") continue
                if (feedingNew(insn) != null) continue // an allocation's own ctor, not a super call
                if (!memberResolves(insn.owner, insn.name, insn.desc, jarClasses)) {
                    pendingCtors += insn.owner to insn.desc
                    changed = true
                }
            }
        }
        return changed
    }

    /** The <init> call that consumes a rewritten allocation: it must name the class it
     *  initializes (the JVM's "wrong initialization method" check), which for an inlined
     *  constructor means the rewritten class - synthesized on it if the jar has no such <init>. */
    private fun rewritePairedCtor(newInsn: TypeInsnNode, wasOwner: String, dexOwner: String, pendingCtors: MutableList<Pair<String, String>>, jarClasses: Map<String, ClassNode>) {
        // The allocation's ctor call can sit past its ARGUMENTS, and an argument can carry whole
        // allocations of its own - a Select filter's values array stacks a hundred `new Pair`
        // / `Pair.<init>` pairs between `new b0` and b0's own ctor. The walk tracks depth so
        // those inner pairs are stepped over, and pairs with the ctor that still names the
        // class this allocation used to be, not merely the next one in line. A label ends it:
        // a construction window never spans control flow (see DexGroundTruth.followingCtorInsn).
        var scan: AbstractInsnNode? = newInsn.next
        var hops = 0
        var depth = 1
        while (scan != null && hops++ < 4000) {
            if (scan is LabelNode) return
            when {
                scan is TypeInsnNode && scan.opcode == Opcodes.NEW -> depth++
                scan is MethodInsnNode && scan.opcode == Opcodes.INVOKESPECIAL && scan.name == "<init>" -> {
                    if (depth == 1) {
                        if (scan.owner == dexOwner) return // already consistent with the rewrite
                        if (scan.owner == wasOwner) {
                            scan.owner = dexOwner
                            if (!memberResolves(dexOwner, scan.name, scan.desc, jarClasses)) pendingCtors += dexOwner to scan.desc
                            return
                        }
                    } else {
                        depth--
                    }
                }
            }
            scan = scan.next
        }
    }

    /** The allocation a constructor call initializes: the NEW the call's receiver was stacked on -
     *  the nearest preceding NEW *not already consumed by an inner constructor*. An argument can
     *  carry allocations of its own (`new Filter$Select(name, arrayOf(Pair(...), Pair(...)))`
     *  stacks a NEW Pair inside the argument window, each closed by its own <init>): the nearest
     *  preceding NEW is then an argument's, and rewriting the outer ctor's owner to it produced
     *  `NEW v2 ... INVOKESPECIAL kotlin/Pair."<init>":(Ljava/lang/String;[Lkotlin/Pair;)V` - a
     *  ctor no class has, and the extension dead at load ("Call to wrong <init> method"). Every
     *  completed inner ctor owns exactly one NEW, so the walk skips those pairs and returns the
     *  first unconsumed NEW: the receiver. Null when there is none in sight. The hop budget must
     *  match rewritePairedCtor's: a values array of a hundred-odd Pairs put 1333 instructions
     *  between a NEW and its ctor, and a walk that gave up earlier fell back to the dex's owner -
     *  reverting the very rewrite the forward pass had just made. */
    private fun feedingNew(call: MethodInsnNode): TypeInsnNode? {
        var scan: AbstractInsnNode? = call.previous
        var hops = 0
        var innerCtors = 0
        while (scan != null && hops++ < 4000) {
            if (scan is MethodInsnNode && scan.opcode == Opcodes.INVOKESPECIAL && scan.name == "<init>") {
                innerCtors++
            } else if (scan is TypeInsnNode && scan.opcode == Opcodes.NEW) {
                if (innerCtors > 0) innerCtors-- else return scan
            }
            scan = scan.previous
        }
        return null
    }

    /** Whether [owner] (as named in the converted jar) has the method [name][desc], by the same
     *  rules the JVM resolves by: the class's own methods, then its superclasses - the jar's
     *  classes directly, anything beyond through reflection. A class that cannot even be loaded
     *  is assumed fine: the converter may reference host classes by names only the host knows. */
    private fun memberResolves(owner: String, name: String, desc: String, jarClasses: Map<String, ClassNode>): Boolean {
        // A constructor never resolves through a superclass: `invokespecial t1.<init>()V`
        // with t1 extending something that has ()V links fine at verify time and throws
        // NoSuchMethodError at runtime - the JVM demands the ctor on the owner itself.
        if (name == "<init>") {
            val own = jarClasses[owner]
            if (own != null) return own.methods.any { it.name == name && it.desc == desc }
        }
        var current: String? = owner
        var depth = 0
        while (current != null && depth++ < 30) {
            val node = jarClasses[current]
            if (node != null) {
                if (node.methods.any { it.name == name && it.desc == desc }) return true
                current = node.superName
                continue
            }
            // Beyond the jar: reflect, walking the superclass chain of real classes.
            return try {
                var cls = Class.forName(current.replace('/', '.'), false, javaClass.classLoader)
                var hops = 0
                while (cls != null && hops++ < 30) {
                    try { cls.getDeclaredMethod(name, *argumentClasses(desc)); return true }
                    catch (_: NoSuchMethodException) { /* try the next ancestor */ }
                    cls = cls.superclass
                }
                // Interfaces too: an invokeinterface target's method may sit on a parent.
                false
            } catch (error: Throwable) {
                true // cannot load the class to tell - assume the converter was right
            }
        }
        return false
    }

    private fun fieldResolves(owner: String, name: String, desc: String, jarClasses: Map<String, ClassNode>): Boolean {
        var current: String? = owner
        var depth = 0
        while (current != null && depth++ < 30) {
            val node = jarClasses[current]
            if (node != null) {
                if (node.fields.any { it.name == name && it.desc == desc }) return true
                current = node.superName
                continue
            }
            return try {
                var cls = Class.forName(current.replace('/', '.'), false, javaClass.classLoader)
                var hops = 0
                while (cls != null && hops++ < 30) {
                    try { cls.getDeclaredField(name); return true }
                    catch (_: NoSuchFieldException) { }
                    cls = cls.superclass
                }
                false
            } catch (error: Throwable) {
                true
            }
        }
        return false
    }

    /** The [org.objectweb.asm.Type]s of a descriptor's arguments, as [Class]es for reflection. */
    private fun argumentClasses(desc: String): Array<Class<*>> =
        org.objectweb.asm.Type.getArgumentTypes(desc).map { type ->
            when (type.sort) {
                org.objectweb.asm.Type.BYTE -> java.lang.Byte.TYPE
                org.objectweb.asm.Type.CHAR -> java.lang.Character.TYPE
                org.objectweb.asm.Type.SHORT -> java.lang.Short.TYPE
                org.objectweb.asm.Type.INT -> java.lang.Integer.TYPE
                org.objectweb.asm.Type.FLOAT -> java.lang.Float.TYPE
                org.objectweb.asm.Type.LONG -> java.lang.Long.TYPE
                org.objectweb.asm.Type.DOUBLE -> java.lang.Double.TYPE
                org.objectweb.asm.Type.BOOLEAN -> java.lang.Boolean.TYPE
                else -> Class.forName(type.descriptor.removePrefix("L").removeSuffix(";").replace('/', '.'), false, javaClass.classLoader)
            }
        }.toTypedArray()

    private fun readClass(bytes: ByteArray): ClassNode =
        ClassNode().also { ClassReader(bytes).accept(it, 0) }

    private fun writeClass(node: ClassNode, renames: Map<String, String>): ByteArray {
        // Frames are recomputed from the actual bytecode: dex2jar's are untrustworthy in general
        // (it writes a generic method's type variables where the JVM expects a class), and a
        // recomputed frame can only describe what the code really does. When a frame needs a
        // common supertype of two classes that cannot be loaded mid-repair, Object stands in.
        val remapper = object : Remapper() {
            override fun map(internalName: String): String = renames[internalName] ?: internalName
        }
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

    /** A constructor the dex-ground-truth repair points callers at but the class never got
     *  (R8 inlined it into its superclass's): [descriptor]'s parameters loaded and passed
     *  straight to the superclass's <init> of the same shape - what the dex's invoke-direct
     *  sequence did. A continuation state class's super only takes the last parameter (the
     *  Continuation), so that shape falls back to it. */
    private fun synthesizeChainingConstructor(node: ClassNode, descriptor: String) {
        val init = MethodNode(Opcodes.ACC_PUBLIC or Opcodes.ACC_SYNTHETIC, "<init>", descriptor, null, null)
        val body = init.instructions
        body.add(VarInsnNode(Opcodes.ALOAD, 0))
        val superDescriptor = continuationSuperDescriptor(node.superName) ?: descriptor
        val superArity = parameterTypes(superDescriptor).size
        val allTypes = parameterTypes(descriptor)
        val wanted = if (superDescriptor != descriptor && allTypes.size >= superArity) allTypes.takeLast(superArity) else allTypes
        var slot = 1
        val slots = mutableListOf<Int>()
        for (type in allTypes) {
            val width = if (type == 'J' || type == 'D') 2 else 1
            slots += slot
            slot += width
        }
        val takeSlots = if (superDescriptor != descriptor && slots.size >= superArity) slots.takeLast(superArity) else slots
        for (i in wanted.indices) body.add(loadInsn(wanted[i], takeSlots[i]))
        body.add(MethodInsnNode(Opcodes.INVOKESPECIAL, node.superName, "<init>", superDescriptor, false))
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

    /** A constructor whose whole body is a single super-call (the Kotlin default-parameters
     *  forwarding shape), but whose parameter loads the converter got wrong: a slot read as a
     *  type it does not hold, or a slot beyond the method's own locals. The loads are regenerated
     *  from the constructor's own descriptor, one load per parameter by its own type, forwarded
     *  to the same super constructor. Fires only when the shapes agree (the super call's argument
     *  list matches the own parameter list type-for-type), which is what a forwarding constructor
     *  is; anything else is left as converted for a narrower repair to find. */
    private fun repairForwardingConstructor(method: MethodNode): Boolean {
        if (method.name != "<init>") return false
        val real = method.instructions?.toArray()?.filter { it.opcode != -1 } ?: return false
        if (real.size < 2 || real.last().opcode != Opcodes.RETURN) return false
        val superCall = real[real.size - 2] as? MethodInsnNode ?: return false
        if (superCall.opcode != Opcodes.INVOKESPECIAL || superCall.name != "<init>") return false
        val ownTypes = parameterTypes(method.desc)
        val superTypes = parameterTypes(superCall.desc)
        if (ownTypes.size != superTypes.size || ownTypes.zip(superTypes).any { it.first != it.second }) return false
        // Any load already correct everywhere: the body needs nothing (the failure then came from
        // another method with the same name - leave it to the next round's location report).
        var slot = 1
        val loads = mutableListOf<VarInsnNode>()
        for (type in ownTypes) {
            loads += loadInsn(type, slot)
            slot += if (type == 'J' || type == 'D') 2 else 1
        }
        val alreadyRight = real.filterIsInstance<VarInsnNode>().let { existing ->
            existing.size == loads.size + 1 &&
                existing.first().opcode == Opcodes.ALOAD && existing.first().`var` == 0 &&
                existing.drop(1).zip(loads).all { (insn, want) -> insn.opcode == want.opcode && insn.`var` == want.`var` }
        }
        if (alreadyRight) return false
        method.instructions.clear()
        method.instructions.add(VarInsnNode(Opcodes.ALOAD, 0))
        for (load in loads) method.instructions.add(load)
        method.instructions.add(MethodInsnNode(Opcodes.INVOKESPECIAL, superCall.owner, superCall.name, superCall.desc, false))
        method.instructions.add(InsnNode(Opcodes.RETURN))
        method.maxLocals = slot
        method.maxStack = 1 + ownTypes.sumOf { if (it == 'J' || it == 'D') 2 else 1 }
        return true
    }

    /** The parameter type characters of a method descriptor, in call order. */
    private fun parameterTypes(descriptor: String): List<Char> {
        val inside = descriptor.substringAfter('(').substringBefore(')')
        val types = mutableListOf<Char>()
        var i = 0
        while (i < inside.length) {
            when (val c = inside[i]) {
                'L' -> { types += 'L'; i = inside.indexOf(';', i) + 1 }
                // An array is ONE reference-typed parameter, whatever its depth or element: the
                // first version advanced a single character, so "[Ljava/lang/Object;" emitted two
                // entries ('[' then its 'L' element) - every arity computed off this was inflated
                // by one per array parameter, and a forwarding-constructor check that trusted it
                // accepted a body the JVM's own descriptor rejected.
                '[' -> {
                    while (i < inside.length && inside[i] == '[') i++
                    if (i < inside.length && inside[i] == 'L') i = inside.indexOf(';', i) + 1 else i++
                    types += 'L'
                }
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


    // --- the fused-register cast ----------------------------------------------------------------

    /** The last repair family: a receiver that arrived through a register R8 shared between
     *  unrelated types - the merged frame says Object, the member access wants a specific class,
     *  and no reference rewrite can help because the reference is right; the VALUE's static type
     *  is what lost the per-path information the dex had. On the paths that reach the access the
     *  value IS that class (the dex verifier guaranteed it), so a checkcast of the receiver is
     *  the JVM form of the same code and cannot fail at runtime.
     *
     *  ASM's analyzer does not reproduce the JVM's merges faithfully (it reported this exact
     *  class clean while the JVM rejected it), so the JVM itself is the oracle: link the class,
     *  read the verifier's own complaint - its message carries the method, the bytecode offset
     *  and the expected type - and patch that one site, then link again. Sites whose receiver
     *  is not a plain local read are left as converted; the next link reports the next site. */
    private fun insertMissingCasts(
        jarClasses: Map<String, ClassNode>,
        jarBytes: MutableMap<String, ByteArray>,
        renames: Map<String, String>,
        markChanged: (String) -> Unit,
    ) {
        val expectedType = Regex("is not assignable to '([^']+)'")
        val location = Regex("Location:\\s+([^.]+)\\.([^ (]+)\\([^)]*\\)[^@]*@(\\d+): (\\w+)")
        for (className in jarClasses.keys.toList()) {
            var attempts = 0
            var patchedAny = false
            // A method can carry dozens of fused-receiver sites (a real one needed 25): the cap
            // is a runaway guard, not a budget - each round repairs exactly one site.
            while (attempts++ < 200) {
                val failure = try {
                    val loader = object : ClassLoader(javaClass.classLoader) {
                        override fun findClass(name: String): Class<*> {
                            // findClass receives dotted names; the jar's entry names are slashed -
                            // a packaged class looked up under its dotted name once meant this
                            // pass silently skipped every class that had a package at all.
                            val bytes = jarBytes["${name.replace('.', '/')}.class"] ?: throw ClassNotFoundException(name)
                            return defineClass(null, bytes, 0, bytes.size)
                        }
                    }
                    // initialize = true, because the JVM verifies a method's code only when the
                    // class initializes (or the method runs): forName(false) links lazily and
                    // never surfaces a constructor the verifier would reject - the g2 shape
                    // (Filter$Select forwarding ctor, "Bad local variable type") loaded "fine"
                    // and then failed the moment a real call instantiated it. Static-init
                    // failures other than verification errors reach the parsers below, match no
                    // repair pattern, and end the round for that class - and this loader is
                    // thrown away afterwards, so a <clinit> that failed here (it expected the
                    // host's Injekt graph, or anything else) is not remembered as a failure by
                    // the class loader that loads the extension for real.
                    Class.forName(className.replace('/', '.'), true, loader).declaredMethods
                    null // the class links: nothing to do
                } catch (error: Throwable) { error.message }
                if (failure == null) break
                val node = jarClasses[className] ?: break
                if (failure.contains("Call to wrong <init>")) {
                    // With a location, the verifier has already done the dataflow: its Reason
                    // names the receiver's own class and the ctor's owner ("Type 'x0' ... is not
                    // assignable to 'java/lang/Object'" - R8 pointed the ctor at a base class,
                    // Object itself when the whole chain inlined away), and the receiver can
                    // reach the call through an astore/aload pair no allocation-adjacent walk can
                    // follow. Re-point the call at the class the value actually is, when that
                    // class carries the ctor the descriptor asks for.
                    val site = location.find(failure)
                    val reason = Regex("Type '([^']+)'[^\\n]*is not assignable to '([^']+)'").find(failure)
                    if (site != null && reason != null) {
                        val methodName = site.groupValues[2].substringBefore('(')
                        val bci = site.groupValues[3].toIntOrNull()
                        val method = node.methods.firstOrNull { it.name == methodName }
                        val receiverClass = reason.groupValues[1]
                        val target = if (method != null && bci != null) instructionAt(jarBytes["$className.class"], node.name, method, bci) else null
                        val insn = target?.let { t -> method!!.instructions.toArray().filter { i -> i.opcode != -1 }.getOrNull(t) }
                        if (insn is MethodInsnNode && insn.opcode == Opcodes.INVOKESPECIAL && insn.name == "<init>" &&
                            insn.owner == reason.groupValues[2] && receiverClass != insn.owner &&
                            memberResolves(receiverClass, "<init>", insn.desc, jarClasses)
                        ) {
                            insn.owner = receiverClass
                            patchedAny = true
                            jarBytes["$className.class"] = writeClass(node, renames)
                            continue
                        }
                    }
                    // Without one: instead of one site, every allocation whose consuming ctor
                    // names a different class is repaired - the allocation becomes what its own
                    // constructor says it is.
                    if (repairWrongInitAllocations(node)) {
                        patchedAny = true
                        jarBytes["$className.class"] = writeClass(node, renames)
                        continue
                    }
                    break
                }
                if (failure.contains("Bad local variable type")) {
                    // The converter mapped the constructor's DEX registers to JVM local slots
                    // one-to-one, but R8's register layout was not the descriptor's parameter
                    // layout: a load reads a slot as a type it does not hold (an aload of an int
                    // parameter), or a slot the method does not even have. The body is rebuilt
                    // from the constructor's own descriptor - each parameter forwarded by its own
                    // type to the super call the class file already carries. Left alone, the
                    // class fails verification at first use, which the app's page surfaces as
                    // "Failed to load: <source> needs something the app does not provide".
                    val site = location.find(failure)
                    val method = node.methods.firstOrNull { it.name == site?.groupValues?.get(2) }
                    if (method != null && repairForwardingConstructor(method)) {
                        patchedAny = true
                        jarBytes["$className.class"] = writeClass(node, renames)
                        continue
                    }
                    break
                }
                val site = location.find(failure) ?: break
                val expected = expectedType.find(failure)?.groupValues?.get(1) ?: break
                val methodSig = site.groupValues[2]
                val bci = site.groupValues[3].toIntOrNull() ?: break
                val methodName = methodSig.substringBefore('(')
                val method = node.methods.firstOrNull { it.name == methodName } ?: break
                // Walk the class's own encoded bytecode to the reported offset: the exact
                // instruction index, no shape guessing (a wrong cast on an unrelated same-owner
                // call is worse than no repair - it once put a checkcast t1 on `this`).
                val target = instructionAt(jarBytes["$className.class"], node.name, method, bci) ?: break
                val insn = method.instructions.toArray().filter { it.opcode != -1 }.getOrNull(target) ?: break
                if (insn.opcode == Opcodes.ATHROW) {
                    // The one-operand shape: the dex held a Throwable-typed exception in a
                    // register the converter also typed as a StringBuilder (R8 sharing); at the
                    // throw the value IS an exception on every path that reaches it. The cast
                    // goes directly before the throw, on the value itself.
                    if (expected != "java/lang/Throwable") break
                    method.instructions.insertBefore(insn, TypeInsnNode(Opcodes.CHECKCAST, expected))
                    patchedAny = true
                    jarBytes["$className.class"] = writeClass(node, renames)
                    continue
                }
                val owner = when (insn) {
                    is MethodInsnNode -> if (insn.opcode == Opcodes.INVOKESTATIC) null else insn.owner
                    is FieldInsnNode -> if (insn.opcode == Opcodes.GETSTATIC || insn.opcode == Opcodes.PUTSTATIC) null else insn.owner
                    else -> null
                }
                // The same merged-register family in an ARGUMENT position: "Type 'java/lang/Object'
                // (current frame, stack[1]) is not assignable to 'java/time/ZoneId'" at an
                // `atZone(zone)` call - the receiver is fine, the zone on top of the stack is the
                // merged register. When the failing slot IS the top of the operand stack, the cast
                // goes directly before the instruction, on that value; the verifier asked for
                // exactly this type at exactly this point, and the dex guaranteed it on this path.
                // Validated against the call's own descriptor (or the field's, or the array's
                // component) so a wrong cast can never be inserted on a guess.
                if (owner != expected) {
                    val slot = Regex("\\(current frame, stack\\[(\\d+)\\]\\)").find(failure)?.groupValues?.get(1)?.toIntOrNull()
                    val depth = Regex("stack: \\{([^}]*)\\}").find(failure)?.groupValues?.get(1)
                        ?.let { frame -> frame.trim().ifEmpty { null }?.split(",")?.size } ?: -1
                    val onTop = slot != null && depth > 0 && slot == depth - 1
                    val castable = when {
                        insn is MethodInsnNode -> {
                            val args = org.objectweb.asm.Type.getArgumentTypes(insn.desc)
                            args.isNotEmpty() && args.last().sort == org.objectweb.asm.Type.OBJECT && args.last().internalName == expected
                        }
                        insn is FieldInsnNode && insn.opcode == Opcodes.PUTFIELD ->
                            insn.desc.startsWith("L") && insn.desc.removePrefix("L").removeSuffix(";") == expected
                        insn.opcode == Opcodes.AASTORE -> true
                        else -> false
                    }
                    if (onTop && castable) {
                        method.instructions.insertBefore(insn, TypeInsnNode(Opcodes.CHECKCAST, expected))
                        patchedAny = true
                        jarBytes["$className.class"] = writeClass(node, renames)
                        continue
                    }
                    break
                }
                val producer = receiverProducer(method, insn) ?: break
                method.instructions.insert(producer, TypeInsnNode(Opcodes.CHECKCAST, expected))
                patchedAny = true
                jarBytes["$className.class"] = writeClass(node, renames)
            }
            if (patchedAny) markChanged(className)
        }
    }

    /** The index (among real instructions, labels and lines skipped) of the instruction at
     *  bytecode offset [bci] in [method], read by decoding the class's encoded code - the same
     *  bytes the JVM's complaint refers to. Null when anything does not line up; the caller then
     *  leaves the class as converted. */
    private fun instructionAt(classBytes: ByteArray?, className: String, method: MethodNode, bci: Int): Int? {
        if (classBytes == null) return null
        val methodStart = encodedMethodOffset(classBytes, className, method) ?: run {
            return null
        }
        val code = ByteArray(classBytes.size - methodStart)
        System.arraycopy(classBytes, methodStart, code, 0, code.size)
        var index = 0
        var offset = 0
        while (offset < bci) {
            val size = encodedSize(code, offset) ?: return null
            offset += size
            index++
        }
        return if (offset == bci) index else null
    }

    /** Where a class file's method bodies start: not decoded per-method (a full attributes
     *  parse); instead the whole class's constant pool is skipped and the method bodies follow in
     *  order, so the byte offset of [method]'s code is found by walking its predecessors. */
    private fun encodedMethodOffset(classBytes: ByteArray, className: String, method: MethodNode): Int? {
        // The Code attributes of every method sit in sequence; their sizes are determined by the
        // instructions themselves, so each method's code offset follows the previous one's. The
        // first method's code offset is found by the class file's own structure parse.
        return methodOffsets(classBytes)[method.name + method.desc]
    }

    /** className.methodName(desc) -> code-attribute bytecode offset, for a v52 class file. */
    private fun methodOffsets(classBytes: ByteArray): Map<String, Int> {
        val out = mutableMapOf<String, Int>()
        try {
            var p = 8
            fun u2(): Int { val v = ((classBytes[p].toInt() and 0xff) shl 8) or (classBytes[p + 1].toInt() and 0xff); p += 2; return v }
            fun u4(): Long { val v = ((classBytes[p].toLong() and 0xff) shl 24) or ((classBytes[p + 1].toLong() and 0xff) shl 16) or ((classBytes[p + 2].toLong() and 0xff) shl 8) or (classBytes[p + 3].toLong() and 0xff); p += 4; return v }
            val cpCount = u2()
            val cp = arrayOfNulls<Int>(cpCount)
            var i = 1
            while (i < cpCount) {
                cp[i] = p
                when (classBytes[p].toInt() and 0xff) {
                    1 -> p += 3 + readUnsignedShort(classBytes, p + 1)
                    3, 4 -> p += 5
                    5, 6 -> { p += 9; i++ } // 8-byte entries take two constant pool slots
                    7, 8, 16, 19, 20 -> p += 3
                    15 -> p += 4
                    9, 10, 11, 12, 17, 18 -> p += 5
                    else -> return emptyMap()
                }
                i++
            }
            p += 6 // access_flags, this_class, super_class
            repeat(u2()) { p += 2 } // interfaces
            repeat(u2()) { // fields
                u2(); u2(); u2()
                repeat(u2()) {
                    val fieldAttributeLength = u4().toInt()
                    p += fieldAttributeLength
                }
            }
            repeat(u2()) { // methods
                val access = u2(); val nameIndex = u2(); val descriptorIndex = u2()
                val name = utf8At(classBytes, cp, nameIndex)
                val descriptor = utf8At(classBytes, cp, descriptorIndex)
                repeat(u2()) {
                    val attributeNameIndex = u2()
                    val attributeLength = u4().toInt()
                    val attributeName = utf8At(classBytes, cp, attributeNameIndex)
                    if (attributeName == "Code" && access and 0x400 == 0) {
                        // max_stack, max_locals, code_length: the bytecode starts 8 bytes in.
                        out["$name$descriptor"] = p + 8
                    }
                    p += attributeLength
                }
            }
        } catch (error: Throwable) {
            return emptyMap()
        }
        return out
    }

    private fun readUnsignedShort(bytes: ByteArray, at: Int): Int =
        ((bytes[at].toInt() and 0xff) shl 8) or (bytes[at + 1].toInt() and 0xff)

    private fun utf8At(bytes: ByteArray, cp: Array<Int?>, index: Int): String {
        val at = cp[index] ?: return ""
        val length = readUnsignedShort(bytes, at + 1)
        return String(bytes, at + 3, length, Charsets.UTF_8)
    }

    /** The size in bytes of the instruction at [offset] of encoded [code], per the JVM's own
     *  instruction encoding. Null for anything this walker does not model. */
    private fun encodedSize(code: ByteArray, offset: Int): Int? {
        val opcode = code[offset].toInt() and 0xff
        return when (opcode) {
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
            0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
            0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d,
            0x2e, 0x2f, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35,
            0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e,
            0x4f, 0x50, 0x51, 0x52, 0x53,
            0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x6f, 0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77,
            0x78, 0x79, 0x7a, 0x7b, 0x7c, 0x7d, 0x7e, 0x7f, 0x80, 0x81, 0x82, 0x83,
            0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x8d, 0x8e, 0x8f, 0x90, 0x91, 0x92, 0x93,
            0x94, 0x95, 0x96, 0x97, 0x98,
            0xbe, 0xbf, 0xc2, 0xc3, 0xac, 0xad, 0xae, 0xaf, 0xb0, 0xb1 -> 1
            0x10, 0x12, 0x15, 0x16, 0x17, 0x18, 0x19, 0x36, 0x37, 0x38, 0x39, 0x3a, 0xbc -> 2
            // wide: loads/stores carry one operand byte (4 total), wide iinc two more (6).
            0xc4 -> if (code[offset + 1].toInt() and 0xff == 0x84) 6 else 4
            0x11, 0x13, 0x14, 0x84, 0x99, 0x9a, 0x9b, 0x9c, 0x9d, 0x9e, 0x9f, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9,
            0xc0, 0xc1, 0xc6, 0xc7, 0xbb, 0xbd, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8 -> 3
            0xc8, 0xc9 -> 5
            // multianewarray: two index bytes, the dimension count, then one byte per dimension.
            0xc5 -> 4 + (code[offset + 3].toInt() and 0xff)
            0xb9, 0xba -> 5
            0xaa -> { // tableswitch: padding to a 4-byte boundary, then default, lo, hi, offsets
                val pad = (4 - ((offset + 1) % 4)) % 4
                val at = offset + 1 + pad
                val lo = readInt(code, at + 4)
                val hi = readInt(code, at + 8)
                1 + pad + 12 + 4 * (hi - lo + 1)
            }
            0xab -> { // lookupswitch: padding, default, count, pairs
                val pad = (4 - ((offset + 1) % 4)) % 4
                val at = offset + 1 + pad
                val count = readInt(code, at + 4)
                1 + pad + 8 + 8 * count
            }
            else -> null
        }
    }

    private fun readInt(bytes: ByteArray, at: Int): Int =
        ((bytes[at].toInt()) shl 24) or ((bytes[at + 1].toInt() and 0xff) shl 16) or
            ((bytes[at + 2].toInt() and 0xff) shl 8) or (bytes[at + 3].toInt() and 0xff)

    /** The instruction that pushes the receiver of [insn]: walk the argument window back value
     *  by value; the producer must be a plain local read for a cast to be insertable after it. */
    private fun receiverProducer(method: MethodNode, insn: AbstractInsnNode): AbstractInsnNode? {
        val argSlots = when (insn) {
            is MethodInsnNode -> org.objectweb.asm.Type.getArgumentTypes(insn.desc).sumOf {
                if (it.sort == org.objectweb.asm.Type.LONG || it.sort == org.objectweb.asm.Type.DOUBLE) 2 else 1
            }
            is FieldInsnNode -> if (insn.opcode == Opcodes.PUTFIELD) 1 else 0
            else -> return null
        }
        var cursor: AbstractInsnNode? = insn.previous
        var remaining = argSlots
        while (remaining > 0 && cursor != null) {
            if (cursor.opcode == -1 || cursor is LabelNode || cursor is JumpInsnNode) return null
            remaining -= pushedUnits(cursor) ?: return null
            cursor = cursor.previous
        }
        val producer = cursor ?: return null
        return if (producer.opcode == Opcodes.ALOAD) producer else null
    }

    /** Every allocation whose consuming <init> call names a different class: the dex mis-
     *  resolved the allocation's type while the constructor kept the real one (a MangaDex
     *  allocated its FilterList as the extension's own v3 class, with the FilterList ctor
     *  right there). The allocation is rewritten to what its own constructor says it is. */
    private fun repairWrongInitAllocations(node: ClassNode): Boolean {
        var changed = false
        for (method in node.methods) {
            val insns = method.instructions ?: continue
            val real = insns.toArray().filter { it.opcode != -1 }
            for ((index, insn) in real.withIndex()) {
                if (insn !is MethodInsnNode || insn.opcode != Opcodes.INVOKESPECIAL || insn.name != "<init>") continue
                // The receiver of an <init> sits below its arguments: walk the arguments back
                // and expect the allocation itself (a NEW, duplicated).
                val argSlots = org.objectweb.asm.Type.getArgumentTypes(insn.desc).sumOf {
                    if (it.sort == org.objectweb.asm.Type.LONG || it.sort == org.objectweb.asm.Type.DOUBLE) 2 else 1
                }
                var cursor = index - 1
                var remaining = argSlots
                while (remaining > 0 && cursor >= 0) {
                    remaining -= pushedUnits(real[cursor]) ?: break
                    cursor--
                }
                if (remaining > 0) continue
                // The receiver push: [NEW X, DUP] for a constructing allocation.
                val dup = real.getOrNull(cursor) ?: continue
                val allocation = real.getOrNull(cursor - 1) as? TypeInsnNode ?: continue
                if (dup.opcode != Opcodes.DUP || allocation.opcode != Opcodes.NEW) continue
                if (allocation.desc != insn.owner) {
                    allocation.desc = insn.owner
                    changed = true
                }
            }
        }
        return changed
    }

    /** How many operand-stack slots [insn] pushes, when it is a plain value source: a load, a
     *  constant, a static field read, a call's result, or a pass-through cast. Anything else -
     *  DUPs, arithmetic, allocations, branches - is not a simple argument and stops the repair. */
    private fun pushedUnits(insn: AbstractInsnNode): Int? = when (insn.opcode) {
        Opcodes.ALOAD, Opcodes.ILOAD, Opcodes.FLOAD -> 1
        Opcodes.LLOAD, Opcodes.DLOAD -> 2
        Opcodes.LDC -> {
            val constant = (insn as LdcInsnNode).cst
            if (constant is Long || constant is Double) 2 else 1
        }
        Opcodes.ACONST_NULL, Opcodes.ICONST_M1, Opcodes.ICONST_0, Opcodes.ICONST_1, Opcodes.ICONST_2,
        Opcodes.ICONST_3, Opcodes.ICONST_4, Opcodes.ICONST_5, Opcodes.FCONST_0, Opcodes.FCONST_1,
        Opcodes.FCONST_2, Opcodes.BIPUSH, Opcodes.SIPUSH -> 1
        Opcodes.LCONST_0, Opcodes.LCONST_1, Opcodes.DCONST_0, Opcodes.DCONST_1 -> 2
        Opcodes.GETSTATIC -> {
            val desc = (insn as FieldInsnNode).desc
            if (desc == "J" || desc == "D") 2 else 1
        }
        Opcodes.INVOKEVIRTUAL, Opcodes.INVOKESTATIC, Opcodes.INVOKEINTERFACE -> {
            val desc = (insn as MethodInsnNode).desc
            when (org.objectweb.asm.Type.getReturnType(desc).sort) {
                org.objectweb.asm.Type.LONG, org.objectweb.asm.Type.DOUBLE -> 2
                org.objectweb.asm.Type.VOID -> 0
                else -> 1
            }
        }
        Opcodes.CHECKCAST -> 1
        else -> null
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
