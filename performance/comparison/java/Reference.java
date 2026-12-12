import java.io.IOException;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.Properties;
import java.util.TreeMap;

/**
 * Prints, as JSON, what `java.util.Properties.load` reads from each `.properties` file of a
 * directory: `{ "<file name without extension>": { "<key>": "<value>" } }`.
 *
 * Run by `reference.ts` (`npm run comparison -- --java`) to produce `expected.json`, the
 * expected result of every compliance case. Needs Java 11 or later (single-file launch):
 * `java Reference.java <directory>`.
 */
public class Reference {
  /** Reads every `.properties` file of the directory given as first argument, and prints the JSON. */
  public static void main(String[] arguments) throws IOException {
    Map<String, Map<String, String>> results = new TreeMap<>();
    try (DirectoryStream<Path> files = Files.newDirectoryStream(Path.of(arguments[0]), "*.properties")) {
      for (Path file : files) {
        Properties properties = new Properties();
        // A reader, so that characters outside Latin-1 are read as they are written (the
        // packages under comparison all receive the content as a string).
        try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
          properties.load(reader);
        }
        Map<String, String> entries = new TreeMap<>();
        for (String key : properties.stringPropertyNames()) {
          entries.put(key, properties.getProperty(key));
        }
        String fileName = file.getFileName().toString();
        results.put(fileName.substring(0, fileName.length() - ".properties".length()), entries);
      }
    }

    StringBuilder json = new StringBuilder("{\n");
    boolean firstCase = true;
    for (Map.Entry<String, Map<String, String>> result : results.entrySet()) {
      json.append(firstCase ? "" : ",\n").append("  ").append(quote(result.getKey())).append(": {");
      firstCase = false;
      boolean firstEntry = true;
      for (Map.Entry<String, String> entry : result.getValue().entrySet()) {
        json.append(firstEntry ? "\n" : ",\n")
            .append("    ")
            .append(quote(entry.getKey()))
            .append(": ")
            .append(quote(entry.getValue()));
        firstEntry = false;
      }
      json.append(firstEntry ? "}" : "\n  }");
    }
    json.append("\n}\n");
    System.out.print(json);
  }

  /** Writes a string as a JSON string, with everything outside printable ASCII escaped. */
  private static String quote(String text) {
    StringBuilder quoted = new StringBuilder("\"");
    for (int index = 0; index < text.length(); index++) {
      char character = text.charAt(index);
      if (character == '"' || character == '\\') {
        quoted.append('\\').append(character);
      } else if (character < 0x20 || character > 0x7e) {
        quoted.append(String.format("\\u%04x", (int) character));
      } else {
        quoted.append(character);
      }
    }
    return quoted.append('"').toString();
  }
}
