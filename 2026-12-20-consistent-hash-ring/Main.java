import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * CLI demo and simulator for {@link ConsistentHashRing}.
 */
public class Main {
    private static final int BAR_WIDTH = 36;

    public static void main(String[] args) {
        if (args.length == 0 || args[0].equals("demo")) {
            runSimulation(
                    List.of("cache-a", "cache-b", "cache-c", "cache-d"),
                    150,
                    10_000,
                    "cache-e",
                    "cache-b"
            );
            return;
        }

        switch (args[0]) {
            case "lookup" -> handleLookup(Arrays.copyOfRange(args, 1, args.length));
            case "simulate" -> handleSimulate(Arrays.copyOfRange(args, 1, args.length));
            case "help", "--help", "-h" -> printUsage();
            default -> {
                System.err.println("Unknown command: " + args[0]);
                printUsage();
                System.exit(1);
            }
        }
    }

    private static void handleLookup(String[] args) {
        if (args.length == 0) {
            System.err.println("Missing <key> for lookup command.");
            printUsage();
            System.exit(1);
        }
        String key = args[0];
        List<String> nodes = List.of("cache-a", "cache-b", "cache-c", "cache-d");
        int vnodes = 150;
        int replicas = 2;

        for (int i = 1; i < args.length; i++) {
            switch (args[i]) {
                case "--nodes" -> nodes = parseList(requireArg(args, ++i, "--nodes"));
                case "--vnodes" -> vnodes = Integer.parseInt(requireArg(args, ++i, "--vnodes"));
                case "--replicas" -> replicas = Integer.parseInt(requireArg(args, ++i, "--replicas"));
                default -> throw new IllegalArgumentException("Unknown option: " + args[i]);
            }
        }

        ConsistentHashRing ring = new ConsistentHashRing(vnodes);
        for (String node : nodes) {
            ring.addNode(node);
        }

        System.out.printf("Key      : %s%n", key);
        System.out.printf("Hash     : 0x%016x%n", ConsistentHashRing.hash(key));
        System.out.printf("Primary  : %s%n", ring.getNode(key));
        System.out.printf("Replicas : %s%n", String.join(" -> ", ring.getNodes(key, replicas)));
    }

    private static void handleSimulate(String[] args) {
        List<String> nodes = List.of("cache-a", "cache-b", "cache-c", "cache-d");
        int vnodes = 150;
        int keyCount = 10_000;
        String addNode = "cache-e";
        String removeNode = "cache-b";

        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--nodes" -> nodes = parseList(requireArg(args, ++i, "--nodes"));
                case "--vnodes" -> vnodes = Integer.parseInt(requireArg(args, ++i, "--vnodes"));
                case "--keys" -> keyCount = Integer.parseInt(requireArg(args, ++i, "--keys"));
                case "--add" -> addNode = requireArg(args, ++i, "--add");
                case "--remove" -> removeNode = requireArg(args, ++i, "--remove");
                default -> throw new IllegalArgumentException("Unknown option: " + args[i]);
            }
        }
        runSimulation(nodes, vnodes, keyCount, addNode, removeNode);
    }

    private static void runSimulation(
            List<String> initialNodes,
            int vnodes,
            int keyCount,
            String nodeToAdd,
            String nodeToRemove
    ) {
        List<String> keys = generateKeys(keyCount);
        ConsistentHashRing ring = new ConsistentHashRing(vnodes);
        for (String node : initialNodes) {
            ring.addNode(node);
        }

        System.out.println("=== Consistent Hash Ring Simulator ===");
        System.out.printf("Nodes: %d | Vnodes/node: %d (total %d) | Keys: %,d%n%n",
                ring.nodeCount(), vnodes, ring.vnodeCount(), keyCount);

        System.out.println("--- Initial Distribution ---");
        printDistribution(ring.analyzeDistribution(keys));

        Map<String, String> beforeAdd = ring.assignAll(keys);
        ring.addNode(nodeToAdd);
        List<String> afterAddNodes = new ArrayList<>(initialNodes);
        afterAddNodes.add(nodeToAdd);

        ConsistentHashRing.RebalanceReport addConsistent = ring.compareAssignments(keys, beforeAdd);
        ConsistentHashRing.RebalanceReport addModulo =
                ConsistentHashRing.compareModuloHashing(keys, initialNodes, afterAddNodes);

        System.out.printf("%n--- After Adding '%s' ---%n", nodeToAdd);
        printDistribution(ring.analyzeDistribution(keys));
        System.out.printf("Key movement (consistent hashing): %,d / %,d (%.2f%%, ideal ~%.2f%%)%n",
                addConsistent.movedKeys(), addConsistent.totalKeys(), addConsistent.movedPercent(),
                100.0 / ring.nodeCount());
        System.out.printf("Key movement (naive modulo hash) : %,d / %,d (%.2f%%)%n",
                addModulo.movedKeys(), addModulo.totalKeys(), addModulo.movedPercent());

        Map<String, String> beforeRemove = ring.assignAll(keys);
        List<String> beforeRemoveNodes = new ArrayList<>(ring.nodes());
        ring.removeNode(nodeToRemove);
        List<String> afterRemoveNodes = new ArrayList<>(ring.nodes());

        ConsistentHashRing.RebalanceReport remConsistent = ring.compareAssignments(keys, beforeRemove);
        ConsistentHashRing.RebalanceReport remModulo =
                ConsistentHashRing.compareModuloHashing(keys, beforeRemoveNodes, afterRemoveNodes);

        System.out.printf("%n--- After Removing '%s' ---%n", nodeToRemove);
        printDistribution(ring.analyzeDistribution(keys));
        System.out.printf("Key movement (consistent hashing): %,d / %,d (%.2f%%, ideal ~%.2f%%)%n",
                remConsistent.movedKeys(), remConsistent.totalKeys(), remConsistent.movedPercent(),
                100.0 / beforeRemoveNodes.size());
        System.out.printf("Key movement (naive modulo hash) : %,d / %,d (%.2f%%)%n",
                remModulo.movedKeys(), remModulo.totalKeys(), remModulo.movedPercent());

        System.out.println("\n--- Sample Replica Preference Lists (RF=3) ---");
        for (String sampleKey : List.of("user:1001", "session:alpha", "order:94821")) {
            System.out.printf("  %-14s -> %s%n",
                    sampleKey, String.join(" -> ", ring.getNodes(sampleKey, 3)));
        }
    }

    private static void printDistribution(ConsistentHashRing.DistributionStats stats) {
        int maxCount = Math.max(1, stats.max());
        for (Map.Entry<String, Integer> entry : stats.counts().entrySet()) {
            int count = entry.getValue();
            double pct = stats.totalKeys() == 0 ? 0.0 : (count * 100.0) / stats.totalKeys();
            int filled = (int) Math.round((count * (double) BAR_WIDTH) / maxCount);
            String bar = "#".repeat(Math.max(0, filled)) + ".".repeat(Math.max(0, BAR_WIDTH - filled));
            System.out.printf("  %-10s |%s| %,6d (%5.2f%%)%n", entry.getKey(), bar, count, pct);
        }
        System.out.printf("  min=%,d  max=%,d  mean=%.1f  stdDev=%.1f  skew=%.3fx%n",
                stats.min(), stats.max(), stats.mean(), stats.stdDev(), stats.skewRatio());
    }

    private static List<String> generateKeys(int count) {
        List<String> keys = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            keys.add("item:" + i);
        }
        return keys;
    }

    private static List<String> parseList(String raw) {
        List<String> items = Arrays.stream(raw.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();
        if (items.isEmpty()) {
            throw new IllegalArgumentException("Expected at least one node in: " + raw);
        }
        return items;
    }

    private static String requireArg(String[] args, int index, String flag) {
        if (index >= args.length) {
            throw new IllegalArgumentException("Missing value for " + flag);
        }
        return args[index];
    }

    private static void printUsage() {
        System.out.println("""
                Usage:
                  java Main [demo]
                  java Main lookup <key> [--nodes a,b,c] [--vnodes 150] [--replicas 2]
                  java Main simulate [--nodes a,b,c] [--vnodes 150] [--keys 10000] [--add e] [--remove b]
                """);
    }
}
