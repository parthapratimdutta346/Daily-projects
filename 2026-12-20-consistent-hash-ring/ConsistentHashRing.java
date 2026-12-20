import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;

/**
 * Zero-dependency consistent hash ring with virtual nodes, weighted capacity,
 * replica preference lists, distribution analytics, and rebalance reporting.
 */
public class ConsistentHashRing {
    private static final int DEFAULT_VNODES = 100;

    private final TreeMap<Long, String> ring = new TreeMap<>();
    private final Map<String, Integer> nodeWeights = new LinkedHashMap<>();
    private final int defaultVnodes;

    public ConsistentHashRing() {
        this(DEFAULT_VNODES);
    }

    public ConsistentHashRing(int defaultVnodes) {
        if (defaultVnodes <= 0) {
            throw new IllegalArgumentException("defaultVnodes must be > 0, got: " + defaultVnodes);
        }
        this.defaultVnodes = defaultVnodes;
    }

    /**
     * Deterministic 64-bit signed hash derived from the first 8 bytes of SHA-256.
     */
    public static long hash(String input) {
        Objects.requireNonNull(input, "input must not be null");
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            return ByteBuffer.wrap(digest, 0, Long.BYTES).getLong();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 MessageDigest unavailable", e);
        }
    }

    /**
     * Adds a node with the ring's default virtual node count.
     * Re-adding an existing node updates its virtual node count cleanly.
     */
    public void addNode(String node) {
        addNode(node, defaultVnodes);
    }

    /**
     * Adds a node with a custom virtual node count (for weighted load distribution).
     */
    public void addNode(String node, int vnodes) {
        validateNodeName(node);
        if (vnodes <= 0) {
            throw new IllegalArgumentException("vnodes must be > 0, got: " + vnodes);
        }
        if (nodeWeights.containsKey(node)) {
            removeNode(node);
        }
        for (int i = 0; i < vnodes; i++) {
            long position = hash(node + "#vn" + i);
            while (ring.containsKey(position) && !node.equals(ring.get(position))) {
                position++;
            }
            ring.put(position, node);
        }
        nodeWeights.put(node, vnodes);
    }

    /**
     * Removes a node and all of its virtual nodes from the ring.
     * Returns true if the node was present and removed.
     */
    public boolean removeNode(String node) {
        Integer vnodes = nodeWeights.remove(node);
        if (vnodes == null) {
            return false;
        }
        ring.entrySet().removeIf(entry -> entry.getValue().equals(node));
        return true;
    }

    public int nodeCount() {
        return nodeWeights.size();
    }

    public int vnodeCount() {
        return ring.size();
    }

    public Set<String> nodes() {
        return Collections.unmodifiableSet(nodeWeights.keySet());
    }

    public boolean isEmpty() {
        return ring.isEmpty();
    }

    /**
     * Returns the primary physical node responsible for the given key.
     */
    public String getNode(String key) {
        if (ring.isEmpty()) {
            throw new IllegalStateException("Cannot route key on an empty ring");
        }
        long position = hash(key);
        Map.Entry<Long, String> entry = ring.ceilingEntry(position);
        if (entry == null) {
            entry = ring.firstEntry();
        }
        return entry.getValue();
    }

    /**
     * Returns up to {@code replicas} distinct physical nodes walking clockwise
     * around the ring from {@code key}'s position.
     */
    public List<String> getNodes(String key, int replicas) {
        if (replicas <= 0) {
            throw new IllegalArgumentException("replicas must be > 0, got: " + replicas);
        }
        if (ring.isEmpty()) {
            return List.of();
        }
        int target = Math.min(replicas, nodeWeights.size());
        List<String> result = new ArrayList<>(target);
        Set<String> seen = new HashSet<>(target);

        long position = hash(key);
        for (String node : ring.tailMap(position, true).values()) {
            if (seen.add(node)) {
                result.add(node);
                if (result.size() == target) {
                    return result;
                }
            }
        }
        for (String node : ring.headMap(position, false).values()) {
            if (seen.add(node)) {
                result.add(node);
                if (result.size() == target) {
                    return result;
                }
            }
        }
        return result;
    }

    /**
     * Maps every key to its current owning node.
     */
    public Map<String, String> assignAll(List<String> keys) {
        Map<String, String> assignments = new HashMap<>(keys.size() * 2);
        for (String key : keys) {
            assignments.put(key, getNode(key));
        }
        return assignments;
    }

    /**
     * Computes key distribution statistics across all registered physical nodes.
     */
    public DistributionStats analyzeDistribution(List<String> keys) {
        Map<String, Integer> counts = new LinkedHashMap<>();
        for (String node : nodeWeights.keySet()) {
            counts.put(node, 0);
        }
        for (String key : keys) {
            String owner = getNode(key);
            counts.merge(owner, 1, Integer::sum);
        }
        return DistributionStats.fromCounts(keys.size(), counts);
    }

    /**
     * Compares current ring ownership against a previous key-to-node snapshot.
     */
    public RebalanceReport compareAssignments(List<String> keys, Map<String, String> before) {
        int moved = 0;
        for (String key : keys) {
            String prev = before.get(key);
            String curr = getNode(key);
            if (!Objects.equals(prev, curr)) {
                moved++;
            }
        }
        return new RebalanceReport(keys.size(), moved);
    }

    /**
     * Computes how many keys would move under naive modulo hashing ({@code floorMod(hash, N)})
     * when changing from {@code beforeNodes} to {@code afterNodes}.
     */
    public static RebalanceReport compareModuloHashing(
            List<String> keys,
            List<String> beforeNodes,
            List<String> afterNodes
    ) {
        if (beforeNodes.isEmpty() || afterNodes.isEmpty()) {
            throw new IllegalArgumentException("Node lists must be non-empty");
        }
        int moved = 0;
        for (String key : keys) {
            long h = hash(key);
            String prev = beforeNodes.get(Math.floorMod(h, beforeNodes.size()));
            String curr = afterNodes.get(Math.floorMod(h, afterNodes.size()));
            if (!prev.equals(curr)) {
                moved++;
            }
        }
        return new RebalanceReport(keys.size(), moved);
    }

    private static void validateNodeName(String node) {
        if (node == null || node.isBlank()) {
            throw new IllegalArgumentException("node name must not be null or blank");
        }
    }

    public record DistributionStats(
            int totalKeys,
            Map<String, Integer> counts,
            int min,
            int max,
            double mean,
            double stdDev,
            double skewRatio
    ) {
        static DistributionStats fromCounts(int totalKeys, Map<String, Integer> counts) {
            if (counts.isEmpty()) {
                return new DistributionStats(totalKeys, counts, 0, 0, 0.0, 0.0, 0.0);
            }
            int min = Integer.MAX_VALUE;
            int max = Integer.MIN_VALUE;
            for (int c : counts.values()) {
                if (c < min) min = c;
                if (c > max) max = c;
            }
            double mean = (double) totalKeys / counts.size();
            double sumSq = 0.0;
            for (int c : counts.values()) {
                double diff = c - mean;
                sumSq += diff * diff;
            }
            double stdDev = Math.sqrt(sumSq / counts.size());
            double skewRatio = mean == 0.0 ? 0.0 : max / mean;
            return new DistributionStats(
                    totalKeys,
                    Collections.unmodifiableMap(new LinkedHashMap<>(counts)),
                    min,
                    max,
                    mean,
                    stdDev,
                    skewRatio
            );
        }
    }

    public record RebalanceReport(int totalKeys, int movedKeys) {
        public double movedPercent() {
            return totalKeys == 0 ? 0.0 : (movedKeys * 100.0) / totalKeys;
        }
    }
}
