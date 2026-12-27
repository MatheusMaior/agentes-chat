package chat.agentes.pushfaces;

import java.util.ArrayList;
import java.util.List;

/** Runs a story on a `RingBook` and prints what it says, a line per step, for `test/ring-book.test.ts`. */
final class RingBookCheck {
  public static void main(String[] steps) {
    RingBook book = new RingBook();
    List<String> said = new ArrayList<>();
    for (String step : steps) {
      String[] s = step.split(" ");
      switch (s[0]) {
        case "push":
          said.add("" + book.push(s[1], or(s[2]), or(s[3]), or(s[4]), or(s[5]), s[6].equals("front"), at(s[7])));
          break;
        case "end":
          said.add("" + book.end(s[1], at(s[2])));
          break;
        case "left":
          said.add("" + book.left(s[1], at(s[2])));
          break;
        case "shown":
          book.shown(s[1], s[2].equals("on"));
          break;
        case "goOn":
          said.add("" + book.goOn(at(s[1])));
          break;
        case "showing":
          said.add("" + book.showing(at(s[1])));
          break;
        case "restart":
          book = RingBook.read(book.saved());
          break;
        case "callStyle":
          said.add("" + RingBook.callStyle(Integer.parseInt(s[1]), s[2].equals("asked")));
          break;
        default:
          throw new IllegalArgumentException(step);
      }
    }
    System.out.println(String.join("\n", said));
  }

  private static String or(String s) {
    return s.equals("-") ? null : s;
  }

  private static long at(String s) {
    return Long.parseLong(s);
  }
}
