import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;

/**
 * Zero-dependency verification suite for {@link ConsistentHashRing}.
 */
public class ConsistentHashRingTest {
    private static int passed = 0;

    public static void main(String[] args) {
        testEmptyRing();
        testDeterministicRouting();
        testUniformDistribution();
        testMinimalRebalanceOnAdd();
        testMinimalRebalanceOnRemove();
        testDistinctReplicas();
        testWeightedNodes();
        testIdempotentAddAndSafeRemove();
        testModuloComparison();
        System.out.printf("ALL %d TESTS PASSED.%n", passed);
    }

    private static void testEmptyRing() {
        ConsistentHashRing ring = new ConsistentHashRing();
        assertTrue(ring.isEmpty(), "new ring should be empty");
        assertEqual(0, ring.nodeCount(), "nodeCount should be 0");
        assertEqual(List.of(), ring.getNodes("k", 2), "replicas on empty ring should be empty");
        boolean threw = false;
        try {
            ring.getNode("k");
        } catch (IllegalStateException expected) {
            threw = true;
        }
        assertTrue(threw, "getNode on empty ring must throw IllegalStateException");
        pass("testEmptyRing");
    }

    private static void testDeterministicRouting() {
        ConsistentHashRing r1 = new ConsistentHashRing(120);
        ConsistentHashRing r2 = new ConsistentHashRing(120);
        for (String n : List.of("n1", "n2", "n3")) {
            r1.addNode(n);
            r2.addNode(n);
        }
        for (int i = 0; i < 200; i++) {
            String key = "session:" + i;
            assertEqual(r1.getNode(key), r2.getNode(key), "routing must be deterministic for " + key);
        }
        pass("testDeterministicRouting");
    }

    private static void testUniformDistribution() {
        ConsistentHashRing ring = new ConsistentHashRing(200);
        for (String n : List.of("a", "b", "c", "d")) {
            ring.addNode(n);
        }
        List<String> keys = keys(4_000);
        ConsistentHashRing.DistributionStats stats = ring.analyzeDistribution(keys);
        assertEqual(4_000, stats.totalKeys(), "totalKeys should match input");
        assertTrue(stats.skewRatio() < 1.25, "skew ratio should stay below 1.25, got " + stats.skewRatio());
        pass("testUniformDistribution");
    }

    private static void testMinimalRebalanceOnAdd() {
        ConsistentHashRing ring = new ConsistentHashRing(150);
        List<String> initial = List.of("n1", "n2", "n3", "n4");
        for (String n : initial) {
            ring.addNode(n);
        }
        List<String> keys = keys(5_000);
        Map<String, String> before = ring.assignAll(keys);
        ring.addNode("n5");

        ConsistentHashRing.RebalanceReport report = ring.compareAssignments(keys, before);
        // Ideal movement is ~20% (1/5). Allow a reasonable band.
        assertTrue(report.movedPercent() > 12.0 && report.movedPercent() < 30.0,
                "expected ~20% movement on add, got " + report.movedPercent());
        pass("testMinimalRebalanceOnAdd");
    }

    private static void testMinimalRebalanceOnRemove() {
        ConsistentHashRing ring = new ConsistentHashRing(150);
        for (String n : List.of("n1", "n2", "n3", "n4", "n5")) {
            ring.addNode(n);
        }
        List<String> keys = keys(5_000);
        Map<String, String> before = ring.assignAll(keys);
        ring.removeNode("n2");

        ConsistentHashRing.RebalanceReport report = ring.compareAssignments(keys, before);
        // Ideal movement is ~20% (1/5).
        assertTrue(report.movedPercent() > 12.0 && report.movedPercent() < 30.0,
                "expected ~20% movement on remove, got " + report.movedPercent());
        // No key should still map to removed node.
        for (String key : keys) {
            assertTrue(!"n2".equals(ring.getNode(key)), "removed node must not receive keys");
        }
        pass("testMinimalRebalanceOnRemove");
    }

    private static void testDistinctReplicas() {
        ConsistentHashRing ring = new ConsistentHashRing(100);
        for (String n : List.of("n1", "n2", "n3")) {
            ring.addNode(n);
        }
        List<String> rf3 = ring.getNodes("order:42", 3);
        assertEqual(3, rf3.size(), "should return 3 replicas");
        assertEqual(3, new HashSet<>(rf3).size(), "replicas must be distinct physical nodes");
        assertEqual(ring.getNode("order:42"), rf3.get(0), "first replica must match primary");

        List<String> capped = ring.getNodes("order:42", 10);
        assertEqual(3, capped.size(), "replicas must be capped at physical node count");
        pass("testDistinctReplicas");
    }

    private static void testWeightedNodes() {
        ConsistentHashRing ring = new ConsistentHashRing();
        ring.addNode("small", 50);
        ring.addNode("large", 250); // 5x weight
        ConsistentHashRing.DistributionStats stats = ring.analyzeDistribution(keys(6_000));
        int smallCount = stats.counts().get("small");
        int largeCount = stats.counts().get("large");
        assertTrue(largeCount > smallCount * 3,
                "weighted node should receive much more traffic: large=" + largeCount + ", small=" + smallCount);
        pass("testWeightedNodes");
    }

    private static void testIdempotentAddAndSafeRemove() {
        ConsistentHashRing ring = new ConsistentHashRing(80);
        ring.addNode("n1");
        assertEqual(80, ring.vnodeCount(), "vnode count after initial add");
        ring.addNode("n1", 40);
        assertEqual(1, ring.nodeCount(), "re-adding node must not duplicate nodeCount");
        assertEqual(40, ring.vnodeCount(), "re-adding node must update vnode count");
        assertTrue(!ring.removeNode("missing"), "removing missing node returns false");
        assertTrue(ring.removeNode("n1"), "removing existing node returns true");
        assertTrue(ring.isEmpty(), "ring should be empty after removing sole node");
        pass("testIdempotentAddAndSafeRemove");
    }

    private static void testModuloComparison() {
        List<String> keys = keys(5_000);
        List<String> before = List.of("a", "b", "c", "d");
        List<String> after = List.of("a", "b", "c", "d", "e");
        ConsistentHashRing.RebalanceReport modulo =
                ConsistentHashRing.compareModuloHashing(keys, before, after);
        assertTrue(modulo.movedPercent() > 65.0,
                "naive modulo hashing should relocate >65% of keys, got " + modulo.movedPercent());
        pass("testModuloComparison");
    }

    private static List<String> keys(int count) {
        List<String> list = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            list.add("key:" + i);
        }
        return list;
    }

    private static void pass(String name) {
        passed++;
        System.out.println("[PASS] " + name);
    }

    private static void assertTrue(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError("Assertion failed: " + message);
        }
    }

    private static void assertEqual(Object expected, Object actual, String message) {
        if (!expected.equals(actual)) {
            throw new AssertionError(message + " | expected=" + expected + ", actual=" + actual);
        }
    }
}
