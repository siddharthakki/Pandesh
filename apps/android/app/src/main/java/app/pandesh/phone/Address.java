package app.pandesh.phone;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The PC's address as it is typed, pasted or handed over, with or without the one-time code of its link. Free of Android, so it is tested on the PC.
 * Only https leaves the phone; plain http is for the phone itself and the emulator's host (network.xml says the same).
 */
final class Address {
    static final Set<String> LOCAL = Set.of("localhost", "127.0.0.1", "10.0.2.2");
    private static final Pattern URL = Pattern.compile("https?://\\S+", Pattern.CASE_INSENSITIVE);
    private static final Pattern CODE = Pattern.compile("[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}");
    private static final String NOT_ONE = "That is not an address. It looks like https://my-pc.example.ts.net";

    /** scheme://host[:port], nothing after it; null when {@link #problem} says what is wrong. */
    final String origin;
    /** The one-time code of a pairing link, or null. */
    final String code;
    final String problem;

    private Address(String origin, String code, String problem) { this.origin = origin; this.code = code; this.problem = problem; }
    private static Address bad(String why) { return new Address(null, null, why); }

    static Address parse(String input) {
        String text = input == null ? "" : input.trim();
        if (text.isEmpty()) return bad("Enter the address of your PC.");
        Matcher link = URL.matcher(text);
        String s = link.find() ? link.group() : text;
        if (!s.contains("://")) s = (LOCAL.contains(s.split("[:/]", 2)[0]) ? "http://" : "https://") + s;
        URI uri;
        try { uri = new URI(s); } catch (URISyntaxException e) { return bad(NOT_ONE); }
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        if (host.isEmpty() || uri.getUserInfo() != null) return bad(NOT_ONE);
        boolean local = LOCAL.contains(host);
        if (!scheme.equals("https") && !(scheme.equals("http") && local))
            return bad("This link is not encrypted, so the app does not use it. Take the https link from Pandesh on your PC.");
        if (!host.contains(".") && !local) return bad("The address is not complete. It looks like https://my-pc.example.ts.net");
        String code = null;
        if (uri.getRawQuery() != null) for (String part : uri.getRawQuery().split("&"))
            if (part.startsWith("pair=")) {
                String c = part.substring(5).replace("-", "").toUpperCase(Locale.ROOT);
                if (CODE.matcher(c).matches()) code = c;
            }
        return new Address(scheme + "://" + host + (uri.getPort() > 0 ? ":" + uri.getPort() : ""), code, null);
    }

    /** True when the page belongs to the PC this app is connected to: same scheme, same host, same port. */
    static boolean same(String origin, String url) {
        if (origin == null || url == null) return false;
        try {
            URI a = new URI(origin), b = new URI(url);
            return b.getHost() != null && b.getUserInfo() == null && a.getScheme().equalsIgnoreCase(b.getScheme())
                && a.getHost().equalsIgnoreCase(b.getHost()) && port(a) == port(b);
        } catch (URISyntaxException | NullPointerException e) { return false; }
    }
    private static int port(URI u) { return u.getPort() > 0 ? u.getPort() : "https".equalsIgnoreCase(u.getScheme()) ? 443 : 80; }

    /** A name or number that exists only inside the person's Tailscale network. */
    static boolean needsTailscale(String origin) {
        try {
            String host = new URI(origin).getHost();
            if (host.endsWith(".ts.net")) return true;
            String[] p = host.split("\\.");
            return p.length == 4 && p[0].equals("100") && Integer.parseInt(p[1]) >= 64 && Integer.parseInt(p[1]) <= 127;
        } catch (Exception e) { return false; }
    }
}
