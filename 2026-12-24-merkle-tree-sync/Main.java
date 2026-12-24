import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * CLI & anti-entropy simulator for {@link MerkleTree}.
 */
public final class Main {

    public static void main(String[] args) {
        if (args.length == 0 || "demo".equalsIgnoreCase(args[0])) {
            runDemo();
            return;
        }

        String command = args[0].toLowerCase();
        Map<String, String> flags = parseFlags(args, 1);

        switch (command) {
            case "tree" -> runTreeCommand(flags);
            case "proof" -> runProofCommand(flags);
            case "diff" -> runDiffCommand(flags);
            case "help", "--help", "-h" -> printUsage();
            default -> {
                System.err.println("Unknown command: " + command);
                printUsage();
                System.exit(1);
            }
        }
    }

    private static void runDemo() {
        System.out.println("=== Merkle Tree Anti-Entropy Sync & Inclusion Proof Lab ===");
        System.out.println();

        Map<String, String> replicaA = new TreeMap<>();
        replicaA.put("cfg:auth.ttl", "3600");
        replicaA.put("cfg:db.pool", "32");
        replicaA.put("cfg:feature.beta", "false");
        replicaA.put("cfg:log.level", "INFO");
        replicaA.put("cfg:rate.burst", "120");
        replicaA.put("cfg:rate.rps", "50");
        replicaA.put("cfg:region", "ap-south-1");
        replicaA.put("cfg:retry.max", "3");

        Map<String, String> replicaB = new TreeMap<>(replicaA);
        // Simulate subtle drift on replica B: one config key diverged
        replicaB.put("cfg:feature.beta", "true");

        MerkleTree treeA = MerkleTree.fromMap(replicaA);
        MerkleTree treeB = MerkleTree.fromMap(replicaB);

        System.out.println("1) Replica A Merkle Root: " + treeA.rootHash());
        System.out.println("   Replica B Merkle Root: " + treeB.rootHash());
        System.out.println();

        Set<String> diffsOnB = treeB.divergentHashesAgainst(treeA);
        System.out.println("2) Replica B ASCII Merkle Tree (*DIFF* marks divergent branch):");
        System.out.print(treeB.renderAsciiTree(diffsOnB));
        System.out.println();

        MerkleTree.DiffResult diff = treeA.diff(treeB);
        System.out.println("3) Anti-Entropy Diff Summary (Replica A vs Replica B):");
        System.out.println("   Identical          : " + diff.identical());
        System.out.println("   Modified keys      : " + diff.modifiedKeys());
        System.out.println("   Added keys         : " + diff.addedKeys());
        System.out.println("   Removed keys       : " + diff.removedKeys());
        System.out.println("   Tree nodes compared: " + diff.nodesCompared() + " (subtrees skipped: " + diff.subtreesSkipped() + ")");
        System.out.printf("   Bandwidth saved    : %.2f%% vs full-table scan%n", diff.bandwidthSavedPercent());
        System.out.println();

        String targetKey = "cfg:rate.rps";
        MerkleTree.Proof proof = treeA.generateProof(targetKey);
        boolean valid = MerkleTree.verifyProof(targetKey, "50", proof, treeA.rootHash());
        boolean tampered = MerkleTree.verifyProof(targetKey, "999", proof, treeA.rootHash());

        System.out.println("4) Cryptographic Inclusion Proof for '" + targetKey + "=50':");
        System.out.println("   Proof steps        : " + proof.steps().size() + " hashes (O(log N))");
        for (int i = 0; i < proof.steps().size(); i++) {
            MerkleTree.ProofStep s = proof.steps().get(i);
            System.out.printf("     step %d: combine %-5s sibling %s%n",
                    i + 1, s.siblingDirection(), MerkleTree.shortHash(s.siblingHash()));
        }
        System.out.println("   Verify valid value : " + valid);
        System.out.println("   Verify tampered val: " + tampered + " (rejected)");
        System.out.println();

        runScaleBenchmark(1024, 3);
    }

    private static void runScaleBenchmark(int entriesCount, int mutations) {
        Map<String, String> left = new TreeMap<>();
        for (int i = 0; i < entriesCount; i++) {
            left.put(String.format("shard:%04d", i), "v1-" + (i * 17));
        }
        Map<String, String> right = new TreeMap<>(left);
        for (int m = 0; m < mutations; m++) {
            int idx = (m * (entriesCount / Math.max(1, mutations))) % entriesCount;
            String k = String.format("shard:%04d", idx);
            right.put(k, "v2-drifted-" + m);
        }

        MerkleTree tLeft = MerkleTree.fromMap(left);
        MerkleTree tRight = MerkleTree.fromMap(right);
        MerkleTree.DiffResult res = tLeft.diff(tRight);

        System.out.printf("5) Cluster Scale Simulation (%d keys, %d drifted keys):%n", entriesCount, mutations);
        System.out.println("   Drifted keys found : " + res.modifiedKeys());
        System.out.println("   Nodes compared     : " + res.nodesCompared() + " (vs " + (entriesCount * 2) + " naive entries)");
        System.out.println("   Subtrees skipped   : " + res.subtreesSkipped());
        System.out.printf("   Sync reduction     : %.2f%%%n", res.bandwidthSavedPercent());
    }

    private static void runTreeCommand(Map<String, String> flags) {
        Map<String, String> entries = parseEntries(requireFlag(flags, "entries"));
        MerkleTree tree = MerkleTree.fromMap(entries);
        System.out.println("Root: " + tree.rootHash());
        System.out.println("Size: " + tree.size() + ", Height: " + tree.height());
        System.out.print(tree.renderAsciiTree());
    }

    private static void runProofCommand(Map<String, String> flags) {
        Map<String, String> entries = parseEntries(requireFlag(flags, "entries"));
        String key = requireFlag(flags, "key");
        MerkleTree tree = MerkleTree.fromMap(entries);
        MerkleTree.Proof proof = tree.generateProof(key);
        String candidateValue = flags.getOrDefault("tamper", entries.get(key));
        boolean verified = MerkleTree.verifyProof(key, candidateValue, proof, tree.rootHash());

        System.out.println("Root    : " + tree.rootHash());
        System.out.println("Key     : " + key);
        System.out.println("Value   : " + candidateValue);
        System.out.println("Steps   : " + proof.steps().size());
        for (int i = 0; i < proof.steps().size(); i++) {
            MerkleTree.ProofStep s = proof.steps().get(i);
            System.out.printf("  [%d] %-5s %s%n", i + 1, s.siblingDirection(), s.siblingHash());
        }
        System.out.println("Verified: " + verified);
        if (!verified) {
            System.exit(2);
        }
    }

    private static void runDiffCommand(Map<String, String> flags) {
        if (flags.containsKey("size")) {
            int size = Integer.parseInt(flags.get("size"));
            int mutations = Integer.parseInt(flags.getOrDefault("mutations", "3"));
            runScaleBenchmark(size, mutations);
            return;
        }
        Map<String, String> left = parseEntries(requireFlag(flags, "left"));
        Map<String, String> right = parseEntries(requireFlag(flags, "right"));
        MerkleTree tLeft = MerkleTree.fromMap(left);
        MerkleTree tRight = MerkleTree.fromMap(right);
        MerkleTree.DiffResult diff = tLeft.diff(tRight);

        System.out.println("Left Root      : " + tLeft.rootHash());
        System.out.println("Right Root     : " + tRight.rootHash());
        System.out.println("Identical      : " + diff.identical());
        System.out.println("Modified       : " + diff.modifiedKeys());
        System.out.println("Added          : " + diff.addedKeys());
        System.out.println("Removed        : " + diff.removedKeys());
        System.out.println("Nodes Compared : " + diff.nodesCompared());
        System.out.println("Subtrees Skipped: " + diff.subtreesSkipped());
        System.out.printf("Bandwidth Saved: %.2f%%%n", diff.bandwidthSavedPercent());
    }

    private static Map<String, String> parseFlags(String[] args, int startIdx) {
        Map<String, String> map = new LinkedHashMap<>();
        for (int i = startIdx; i < args.length; i++) {
            String arg = args[i];
            if (arg.startsWith("--")) {
                String name = arg.substring(2);
                if (i + 1 < args.length && !args[i + 1].startsWith("--")) {
                    map.put(name, args[++i]);
                } else {
                    map.put(name, "true");
                }
            }
        }
        return map;
    }

    private static Map<String, String> parseEntries(String spec) {
        Map<String, String> map = new TreeMap<>();
        if (spec == null || spec.isBlank()) {
            return map;
        }
        for (String pair : spec.split(",")) {
            int eq = pair.indexOf('=');
            if (eq <= 0) {
                throw new IllegalArgumentException("Expected key=value entry, got: " + pair);
            }
            map.put(pair.substring(0, eq).trim(), pair.substring(eq + 1).trim());
        }
        return map;
    }

    private static String requireFlag(Map<String, String> flags, String key) {
        String value = flags.get(key);
        if (value == null) {
            throw new IllegalArgumentException("Missing required flag --" + key);
        }
        return value;
    }

    private static void printUsage() {
        System.out.println("""
                Usage:
                  java Main [demo]
                  java Main tree  --entries k1=v1,k2=v2,...
                  java Main proof --entries k1=v1,k2=v2,... --key k1 [--tamper forged]
                  java Main diff  --left k1=v1,k2=v2 --right k1=v1,k2=v9
                  java Main diff  --size 1024 --mutations 3
                """);
    }
}
