import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Random;

/**
 * Zero-dependency verification suite for {@link MerkleTree} and {@link Main}.
 */
public class MerkleTreeTest {

    private static int passed = 0;

    public static void main(String[] args) throws Exception {
        testEmptyTree();
        testSingleLeafTreeAndProof();
        testInsertionOrderCanonicalRoot();
        testLengthPrefixedEncodingPreventsBoundaryCollision();
        testInclusionProofValidAndTampered();
        testDiffIdenticalTreesSkipsInOneComparison();
        testDiffAddedRemovedModifiedKeys();
        testDiffDisjointAndEmptyTrees();
        testLargeReplicaAntiEntropySavings();
        testAsciiRenderContainsRootAndEntries();
        testCliEndToEnd();
        System.out.printf("ALL %d TESTS PASSED.%n", passed);
    }

    private static void testEmptyTree() {
        MerkleTree empty = MerkleTree.empty();
        assertTrue(empty.isEmpty(), "empty tree should report isEmpty");
        assertEqual(0, empty.size(), "empty tree size should be 0");
        assertEqual(64, empty.rootHashHex().length(), "SHA-256 hex length should be 64");
        assertTrue(empty.get("missing").isEmpty(), "lookup on empty tree should be empty");
        assertTrue(empty.generateProof("missing").isEmpty(), "proof on empty tree should be empty");
        assertEqual(empty.rootHashHex(), MerkleTree.fromMap(Map.of()).rootHashHex(),
                "fromMap(empty) should match empty()");
        pass("testEmptyTree");
    }

    private static void testSingleLeafTreeAndProof() {
        MerkleTree tree = MerkleTree.fromMap(Map.of("alpha", "100"));
        assertFalse(tree.isEmpty(), "single-leaf tree should not be empty");
        assertEqual(1, tree.size(), "single-leaf tree size should be 1");
        assertEqual(Optional.of("100"), tree.get("alpha"), "get should return value");

        MerkleTree.InclusionProof proof = tree.generateProof("alpha").orElseThrow();
        assertEqual(0, proof.steps().size(), "single-leaf proof should have 0 steps");
        assertTrue(MerkleTree.verifyProof(proof), "single-leaf proof must verify");

        MerkleTree.InclusionProof badValue = new MerkleTree.InclusionProof(
                proof.key(), "101", proof.rootHashHex(), proof.steps());
        assertFalse(MerkleTree.verifyProof(badValue), "tampered value must fail verification");
        pass("testSingleLeafTreeAndProof");
    }

    private static void testInsertionOrderCanonicalRoot() {
        List<String> keys = new ArrayList<>();
        for (int i = 0; i < 40; i++) {
            keys.add("node:" + i + ":role");
        }
        Map<String, String> forward = new LinkedHashMap<>();
        for (String k : keys) {
            forward.put(k, "val-" + k);
        }

        List<String> shuffled = new ArrayList<>(keys);
        Collections.shuffle(shuffled, new Random(42L));
        Map<String, String> randomOrder = new LinkedHashMap<>();
        for (String k : shuffled) {
            randomOrder.put(k, "val-" + k);
        }

        MerkleTree t1 = MerkleTree.fromMap(forward);
        MerkleTree t2 = MerkleTree.fromMap(randomOrder);
        assertEqual(t1.rootHashHex(), t2.rootHashHex(),
                "canonical radix Merkle tree must yield identical root regardless of insertion order");
        pass("testInsertionOrderCanonicalRoot");
    }

    private static void testLengthPrefixedEncodingPreventsBoundaryCollision() {
        MerkleTree t1 = MerkleTree.fromMap(Map.of("ab", "c"));
        MerkleTree t2 = MerkleTree.fromMap(Map.of("a", "bc"));
        assertTrue(!t1.rootHashHex().equals(t2.rootHashHex()),
                "length-prefixed leaf hashing must separate ('ab','c') from ('a','bc')");
        pass("testLengthPrefixedEncodingPreventsBoundaryCollision");
    }

    private static void testInclusionProofValidAndTampered() {
        Map<String, String> map = new LinkedHashMap<>();
        for (int i = 0; i < 32; i++) {
            map.put("k-" + i, "v-" + i);
        }
        MerkleTree tree = MerkleTree.fromMap(map);

        for (int i = 0; i < 32; i++) {
            String key = "k-" + i;
            MerkleTree.InclusionProof proof = tree.generateProof(key).orElseThrow();
            assertTrue(MerkleTree.verifyProof(proof), "valid proof failed for " + key);
        }
        assertTrue(tree.generateProof("non-existent").isEmpty(),
                "non-existent key should return empty proof");

        MerkleTree.InclusionProof sample = tree.generateProof("k-7").orElseThrow();
        MerkleTree.InclusionProof tamperedVal = new MerkleTree.InclusionProof(
                sample.key(), "forged", sample.rootHashHex(), sample.steps());
        assertFalse(MerkleTree.verifyProof(tamperedVal), "tampered value must fail");

        MerkleTree.InclusionProof tamperedKey = new MerkleTree.InclusionProof(
                "k-8", sample.value(), sample.rootHashHex(), sample.steps());
        assertFalse(MerkleTree.verifyProof(tamperedKey), "tampered key must fail");

        List<MerkleTree.ProofStep> badSteps = new ArrayList<>(sample.steps());
        MerkleTree.ProofStep first = badSteps.get(0);
        String flippedHex = (first.siblingHashHex().startsWith("0") ? "1" : "0")
                + first.siblingHashHex().substring(1);
        badSteps.set(0, new MerkleTree.ProofStep(first.splitBit(), first.siblingSide(), flippedHex));
        MerkleTree.InclusionProof tamperedSibling = new MerkleTree.InclusionProof(
                sample.key(), sample.value(), sample.rootHashHex(), badSteps);
        assertFalse(MerkleTree.verifyProof(tamperedSibling), "tampered sibling hash must fail");

        MerkleTree.ProofStep flippedSide = new MerkleTree.ProofStep(
                first.splitBit(),
                first.siblingSide() == MerkleTree.Side.LEFT ? MerkleTree.Side.RIGHT : MerkleTree.Side.LEFT,
                first.siblingHashHex());
        badSteps.set(0, flippedSide);
        MerkleTree.InclusionProof tamperedSide = new MerkleTree.InclusionProof(
                sample.key(), sample.value(), sample.rootHashHex(), badSteps);
        assertFalse(MerkleTree.verifyProof(tamperedSide), "tampered sibling side must fail");
        pass("testInclusionProofValidAndTampered");
    }

    private static void testDiffIdenticalTreesSkipsInOneComparison() {
        Map<String, String> data = new LinkedHashMap<>();
        for (int i = 0; i < 100; i++) {
            data.put("item:" + i, "payload:" + i);
        }
        MerkleTree a = MerkleTree.fromMap(data);
        MerkleTree b = MerkleTree.fromMap(data);

        MerkleTree.DiffReport report = a.diff(b);
        assertTrue(report.isIdentical(), "identical trees must produce empty diff");
        assertEqual(1, report.hashComparisons(), "identical trees must short-circuit at root in 1 comparison");
        assertEqual(1, report.subtreesSkipped(), "root subtree should be counted as skipped");
        pass("testDiffIdenticalTreesSkipsInOneComparison");
    }

    private static void testDiffAddedRemovedModifiedKeys() {
        Map<String, String> left = new LinkedHashMap<>();
        left.put("a", "1");
        left.put("b", "2");
        left.put("c", "3");
        left.put("d", "4");

        Map<String, String> right = new LinkedHashMap<>();
        right.put("a", "1");        // unchanged
        right.put("b", "2-edited"); // modified
        right.put("d", "4");        // unchanged
        right.put("e", "5");        // added ("c" removed)

        MerkleTree leftTree = MerkleTree.fromMap(left);
        MerkleTree rightTree = MerkleTree.fromMap(right);
        MerkleTree.DiffReport report = leftTree.diff(rightTree);

        assertEqual(3, report.entries().size(), "should detect exactly 3 differences");
        assertEqual(
                new MerkleTree.DiffEntry(MerkleTree.DiffType.MODIFIED, "b", "2", "2-edited"),
                report.entries().get(0),
                "modified entry mismatch");
        assertEqual(
                new MerkleTree.DiffEntry(MerkleTree.DiffType.REMOVED, "c", "3", null),
                report.entries().get(1),
                "removed entry mismatch");
        assertEqual(
                new MerkleTree.DiffEntry(MerkleTree.DiffType.ADDED, "e", null, "5"),
                report.entries().get(2),
                "added entry mismatch");
        pass("testDiffAddedRemovedModifiedKeys");
    }

    private static void testDiffDisjointAndEmptyTrees() {
        MerkleTree empty = MerkleTree.empty();
        MerkleTree nonEmpty = MerkleTree.fromMap(Map.of("x", "1", "y", "2"));

        MerkleTree.DiffReport emptyVsEmpty = empty.diff(empty);
        assertTrue(emptyVsEmpty.isIdentical(), "empty vs empty should be identical");

        MerkleTree.DiffReport emptyVsNon = empty.diff(nonEmpty);
        assertEqual(2, emptyVsNon.entries().size(), "empty vs 2-key tree should have 2 ADDED");
        assertTrue(emptyVsNon.entries().stream()
                        .allMatch(e -> e.type() == MerkleTree.DiffType.ADDED),
                "all entries should be ADDED");

        MerkleTree.DiffReport nonVsEmpty = nonEmpty.diff(empty);
        assertEqual(2, nonVsEmpty.entries().size(), "2-key tree vs empty should have 2 REMOVED");
        assertTrue(nonVsEmpty.entries().stream()
                        .allMatch(e -> e.type() == MerkleTree.DiffType.REMOVED),
                "all entries should be REMOVED");

        MerkleTree disjoint = MerkleTree.fromMap(Map.of("z1", "10", "z2", "20"));
        MerkleTree.DiffReport disjointDiff = nonEmpty.diff(disjoint);
        assertEqual(4, disjointDiff.entries().size(), "disjoint 2+2 diff should emit 4 entries");
        pass("testDiffDisjointAndEmptyTrees");
    }

    private static void testLargeReplicaAntiEntropySavings() {
        Map<String, String> left = new LinkedHashMap<>();
        Map<String, String> right = new LinkedHashMap<>();
        for (int i = 0; i < 500; i++) {
            String k = "record:" + i;
            String v = "hash-" + i;
            left.put(k, v);
            right.put(k, v);
        }
        right.put("record:42", "updated-42");
        right.remove("record:250");
        right.put("record:500", "added-500");

        MerkleTree leftTree = MerkleTree.fromMap(left);
        MerkleTree rightTree = MerkleTree.fromMap(right);
        MerkleTree.DiffReport report = leftTree.diff(rightTree);

        assertEqual(3, report.entries().size(), "expected exactly 3 deltas in 500-key cluster");
        assertTrue(report.hashComparisons() < 80,
                "expected < 80 hash comparisons for 3 changes in 500 keys, got "
                        + report.hashComparisons());
        assertTrue(report.comparisonSavingsPercent() > 90.0,
                "expected > 90% savings vs full scan, got " + report.comparisonSavingsPercent());
        pass("testLargeReplicaAntiEntropySavings");
    }

    private static void testAsciiRenderContainsRootAndEntries() {
        MerkleTree tree = MerkleTree.fromMap(Map.of("env", "prod", "region", "ap-south-1"));
        String ascii = tree.renderAsciiTree();
        assertTrue(ascii.contains("MerkleTree(size=2"), "ASCII output should include tree size");
        assertTrue(ascii.contains("env=prod"), "ASCII output should include leaf env=prod");
        assertTrue(ascii.contains("region=ap-south-1"), "ASCII output should include leaf region");
        pass("testAsciiRenderContainsRootAndEntries");
    }

    private static void testCliEndToEnd() throws IOException {
        Path tempDir = Files.createTempDirectory("merkle-cli-test");
        Path leftFile = tempDir.resolve("left.kv");
        Path rightFile = tempDir.resolve("right.kv");
        Files.writeString(leftFile, "# replica A\nalpha=1\nbeta=2\ngamma=3\n", StandardCharsets.UTF_8);
        Files.writeString(rightFile, "alpha=1\nbeta=22\ndelta=4\n", StandardCharsets.UTF_8);

        ByteArrayOutputStream outBuf = new ByteArrayOutputStream();
        ByteArrayOutputStream errBuf = new ByteArrayOutputStream();
        PrintStream out = new PrintStream(outBuf, true, StandardCharsets.UTF_8);
        PrintStream err = new PrintStream(errBuf, true, StandardCharsets.UTF_8);

        int demoCode = Main.run(new String[] {"demo"}, out, err);
        assertEqual(0, demoCode, "demo command should exit 0");
        assertTrue(outBuf.toString(StandardCharsets.UTF_8).contains("Authentic Check : true"),
                "demo output should confirm authentic proof");

        outBuf.reset();
        int diffCode = Main.run(
                new String[] {"diff", leftFile.toString(), rightFile.toString()}, out, err);
        assertEqual(0, diffCode, "diff command should exit 0");
        String diffOutput = outBuf.toString(StandardCharsets.UTF_8);
        assertTrue(diffOutput.contains("[~] MODIFIED beta: 2 -> 22"), "diff should show MODIFIED beta");
        assertTrue(diffOutput.contains("[-] REMOVED  gamma"), "diff should show REMOVED gamma");
        assertTrue(diffOutput.contains("[+] ADDED    delta = 4"), "diff should show ADDED delta");

        outBuf.reset();
        int proveCode = Main.run(new String[] {"prove", rightFile.toString(), "beta"}, out, err);
        assertEqual(0, proveCode, "prove command should exit 0");
        String proveOutput = outBuf.toString(StandardCharsets.UTF_8);
        String rootLine = extractLineValue(proveOutput, "Root Hash :");
        String stepsLine = extractLineValue(proveOutput, "Steps     :");

        outBuf.reset();
        int verifyValid = Main.run(
                new String[] {"verify", rootLine, "beta", "22", stepsLine}, out, err);
        assertEqual(0, verifyValid, "verify command should exit 0 for valid proof");

        int verifyInvalid = Main.run(
                new String[] {"verify", rootLine, "beta", "999", stepsLine}, out, err);
        assertEqual(2, verifyInvalid, "verify command should exit 2 for invalid proof");

        Files.deleteIfExists(leftFile);
        Files.deleteIfExists(rightFile);
        Files.deleteIfExists(tempDir);
        pass("testCliEndToEnd");
    }

    private static String extractLineValue(String text, String prefix) {
        for (String line : text.split("\\R")) {
            if (line.startsWith(prefix)) {
                return line.substring(prefix.length()).trim();
            }
        }
        throw new AssertionError("Missing line starting with: " + prefix);
    }

    private static void pass(String name) {
        passed++;
        System.out.println("[PASS] " + name);
    }

    private static void assertTrue(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }

    private static void assertFalse(boolean condition, String message) {
        if (condition) {
            throw new AssertionError(message);
        }
    }

    private static void assertEqual(Object expected, Object actual, String message) {
        if (!Objects.equals(expected, actual)) {
            throw new AssertionError(message + " (expected=" + expected + ", actual=" + actual + ")");
        }
    }
}
