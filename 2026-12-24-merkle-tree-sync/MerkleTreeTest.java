import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * Zero-dependency verification suite for {@link MerkleTree} and {@link Main}.
 */
public final class MerkleTreeTest {
    private static int passed = 0;

    public static void main(String[] args) {
        testEmptyTree();
        testSingleEntryAndProof();
        testOrderIndependentDeterministicRoot();
        testInclusionProofAllLeaves();
        testTamperDetection();
        testIdenticalDiffSkipsAtRoot();
        testSingleMutationSkipsCleanSubtrees();
        testAdditionsAndRemovalsDiff();
        testLargeClusterAntiEntropySavings();
        testAsciiRenderingAndHighlights();
        testCliCommands();
        System.out.printf("ALL %d TESTS PASSED.%n", passed);
    }

    private static void testEmptyTree() {
        MerkleTree empty1 = MerkleTree.fromMap(Map.of());
        MerkleTree empty2 = MerkleTree.fromEntries(List.of());
        assertTrue(empty1.isEmpty(), "empty tree must report isEmpty");
        assertEqual(0, empty1.size(), "empty tree size must be 0");
        assertEqual(empty1.rootHash(), empty2.rootHash(), "empty roots must match");
        assertTrue(empty1.diff(empty2).identical(), "two empty trees must diff as identical");

        boolean threw = false;
        try {
            empty1.generateProof("missing");
        } catch (IllegalArgumentException expected) {
            threw = true;
        }
        assertTrue(threw, "proof for missing key must throw");
        pass("testEmptyTree");
    }

    private static void testSingleEntryAndProof() {
        MerkleTree tree = MerkleTree.fromMap(Map.of("alpha", "42"));
        assertEqual(1, tree.size(), "size should be 1");
        assertEqual(1, tree.height(), "height should be 1");

        MerkleTree.Proof proof = tree.generateProof("alpha");
        assertEqual(0, proof.steps().size(), "single leaf proof needs 0 sibling steps");
        assertTrue(MerkleTree.verifyProof("alpha", "42", proof, tree.rootHash()),
                "single-leaf proof must verify");
        assertTrue(!MerkleTree.verifyProof("alpha", "43", proof, tree.rootHash()),
                "tampered value must fail verification");
        pass("testSingleEntryAndProof");
    }

    private static void testOrderIndependentDeterministicRoot() {
        Map<String, String> m1 = new LinkedHashMap<>();
        m1.put("z", "10");
        m1.put("a", "20");
        m1.put("m", "30");
        m1.put("c", "40");
        m1.put("k", "50");

        Map<String, String> m2 = new LinkedHashMap<>();
        m2.put("k", "50");
        m2.put("c", "40");
        m2.put("a", "20");
        m2.put("z", "10");
        m2.put("m", "30");

        MerkleTree t1 = MerkleTree.fromMap(m1);
        MerkleTree t2 = MerkleTree.fromMap(m2);
        assertEqual(t1.rootHash(), t2.rootHash(), "roots must be canonical regardless of insertion order");
        pass("testOrderIndependentDeterministicRoot");
    }

    private static void testInclusionProofAllLeaves() {
        for (int n : List.of(2, 3, 5, 7, 8, 13, 16)) {
            Map<String, String> data = new TreeMap<>();
            for (int i = 0; i < n; i++) {
                data.put("key-" + String.format("%02d", i), "val-" + i);
            }
            MerkleTree tree = MerkleTree.fromMap(data);
            for (Map.Entry<String, String> e : data.entrySet()) {
                MerkleTree.Proof proof = tree.generateProof(e.getKey());
                assertTrue(MerkleTree.verifyProof(e.getKey(), e.getValue(), proof, tree.rootHash()),
                        "proof must verify for n=" + n + ", key=" + e.getKey());
            }
        }
        pass("testInclusionProofAllLeaves");
    }

    private static void testTamperDetection() {
        MerkleTree tree = MerkleTree.fromMap(Map.of(
                "k1", "v1",
                "k2", "v2",
                "k3", "v3",
                "k4", "v4"));
        MerkleTree.Proof proof = tree.generateProof("k2");

        assertTrue(!MerkleTree.verifyProof("k2", "forged", proof, tree.rootHash()),
                "modified value must fail proof check");
        assertTrue(!MerkleTree.verifyProof("k3", "v2", proof, tree.rootHash()),
                "wrong key must fail proof check");
        assertTrue(!MerkleTree.verifyProof("k2", "v2", proof, "0".repeat(64)),
                "wrong root must fail proof check");
        // Domain separation check: leaf hash != internal hash even with crafted bytes
        assertTrue(!MerkleTree.hashLeaf("a", "b").equals(MerkleTree.hashInternal("0".repeat(64), "0".repeat(64))),
                "leaf and internal hashes must remain distinct");
        pass("testTamperDetection");
    }

    private static void testIdenticalDiffSkipsAtRoot() {
        Map<String, String> data = new TreeMap<>();
        for (int i = 0; i < 64; i++) {
            data.put(String.format("k:%03d", i), "payload-" + i);
        }
        MerkleTree a = MerkleTree.fromMap(data);
        MerkleTree b = MerkleTree.fromMap(data);

        MerkleTree.DiffResult diff = a.diff(b);
        assertTrue(diff.identical(), "identical trees must report identical=true");
        assertEqual(1, diff.nodesCompared(), "identical trees should stop at root (1 comparison)");
        assertEqual(1, diff.subtreesSkipped(), "root subtree should be skipped");
        assertEqual(0, diff.totalDivergentKeys(), "0 divergent keys expected");
        pass("testIdenticalDiffSkipsAtRoot");
    }

    private static void testSingleMutationSkipsCleanSubtrees() {
        Map<String, String> left = new TreeMap<>();
        for (int i = 0; i < 64; i++) {
            left.put(String.format("k:%03d", i), "v-" + i);
        }
        Map<String, String> right = new TreeMap<>(left);
        right.put("k:042", "v-42-mutated");

        MerkleTree tLeft = MerkleTree.fromMap(left);
        MerkleTree tRight = MerkleTree.fromMap(right);
        MerkleTree.DiffResult diff = tLeft.diff(tRight);

        assertTrue(!diff.identical(), "mutated trees must not be identical");
        assertEqual(List.of("k:042"), diff.modifiedKeys(), "only k:042 should be modified");
        assertEqual(List.of(), diff.addedKeys(), "no keys added");
        assertEqual(List.of(), diff.removedKeys(), "no keys removed");
        // For 64 leaves, binary descent visits 1 + 2*6 = 13 nodes (vs 128 naive entries)
        assertTrue(diff.nodesCompared() <= 15, "expected <=15 node comparisons, got " + diff.nodesCompared());
        assertTrue(diff.bandwidthSavedPercent() > 85.0, "expected >85% bandwidth saved");
        pass("testSingleMutationSkipsCleanSubtrees");
    }

    private static void testAdditionsAndRemovalsDiff() {
        Map<String, String> left = new TreeMap<>();
        for (int i = 0; i < 32; i++) {
            left.put(String.format("item:%02d", i), "val-" + i);
        }
        Map<String, String> right = new TreeMap<>(left);
        right.remove("item:03");
        right.put("item:10", "val-10-changed");
        right.put("item:99", "val-99-new");

        MerkleTree tLeft = MerkleTree.fromMap(left);
        MerkleTree tRight = MerkleTree.fromMap(right);
        MerkleTree.DiffResult diff = tLeft.diff(tRight);

        assertEqual(List.of("item:10"), diff.modifiedKeys(), "modified key mismatch");
        assertEqual(List.of("item:99"), diff.addedKeys(), "added key mismatch");
        assertEqual(List.of("item:03"), diff.removedKeys(), "removed key mismatch");
        pass("testAdditionsAndRemovalsDiff");
    }

    private static void testLargeClusterAntiEntropySavings() {
        Map<String, String> left = new TreeMap<>();
        for (int i = 0; i < 1024; i++) {
            left.put(String.format("node:%04d", i), "state-" + i);
        }
        Map<String, String> right = new TreeMap<>(left);
        right.put("node:0017", "corrupted");
        right.put("node:0891", "corrupted");

        MerkleTree.DiffResult diff = MerkleTree.fromMap(left).diff(MerkleTree.fromMap(right));
        assertEqual(List.of("node:0017", "node:0891"), diff.modifiedKeys(), "both drifted keys must be identified");
        assertTrue(diff.nodesCompared() < 60, "expected <60 node checks for 1024 keys, got " + diff.nodesCompared());
        assertTrue(diff.bandwidthSavedPercent() > 95.0, "expected >95% bandwidth saved");
        pass("testLargeClusterAntiEntropySavings");
    }

    private static void testAsciiRenderingAndHighlights() {
        MerkleTree a = MerkleTree.fromMap(Map.of("a", "1", "b", "2", "c", "3", "d", "4"));
        MerkleTree b = MerkleTree.fromMap(Map.of("a", "1", "b", "9", "c", "3", "d", "4"));
        Set<String> diffs = b.divergentHashesAgainst(a);
        String rendered = b.renderAsciiTree(diffs);
        assertTrue(rendered.contains("[ROOT]"), "ASCII tree must contain [ROOT]");
        assertTrue(rendered.contains("[LEAF] b=9"), "ASCII tree must contain mutated leaf");
        assertTrue(rendered.contains("*DIFF*"), "ASCII tree must mark divergent branches");
        pass("testAsciiRenderingAndHighlights");
    }

    private static void testCliCommands() {
        PrintStream originalOut = System.out;
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        try {
            System.setOut(new PrintStream(buffer));
            Main.main(new String[] { "demo" });
            Main.main(new String[] { "tree", "--entries", "a=1,b=2,c=3,d=4" });
            Main.main(new String[] { "proof", "--entries", "a=1,b=2,c=3,d=4", "--key", "c" });
            Main.main(new String[] { "diff", "--left", "a=1,b=2,c=3,d=4", "--right", "a=1,b=9,c=3,d=4" });
        } finally {
            System.setOut(originalOut);
        }
        String out = buffer.toString();
        assertTrue(out.contains("Verify valid value : true"), "demo output missing proof verification");
        assertTrue(out.contains("Verified: true"), "proof CLI output missing verification");
        assertTrue(out.contains("Modified       : [b]"), "diff CLI output missing modified key");
        pass("testCliCommands");
    }

    private static void assertTrue(boolean cond, String message) {
        if (!cond) {
            throw new AssertionError("Assertion failed: " + message);
        }
    }

    private static void assertEqual(Object expected, Object actual, String message) {
        if (!java.util.Objects.equals(expected, actual)) {
            throw new AssertionError(message + " | expected=" + expected + ", actual=" + actual);
        }
    }

    private static void pass(String name) {
        passed++;
        System.out.println("PASS: " + name);
    }
}
