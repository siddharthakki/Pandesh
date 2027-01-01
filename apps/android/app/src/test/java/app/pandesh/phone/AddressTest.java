package app.pandesh.phone;

import static org.junit.Assert.*;
import org.junit.Test;

public class AddressTest {
    private static String origin(String s) { return Address.parse(s).origin; }

    @Test public void takesTheLinkOfThePcWithOrWithoutItsCode() {
        Address a = Address.parse("https://my-pc.example.ts.net/?pair=ABCD-EFGH");
        assertEquals("https://my-pc.example.ts.net", a.origin);
        assertEquals("ABCDEFGH", a.code);
        assertEquals("https://my-pc.example.ts.net", origin("my-pc.example.ts.net"));
        assertEquals("https://my-pc.example.ts.net:8443", origin("Open this: https://My-PC.example.ts.net:8443/x?y=1 on your phone"));
        assertNull(Address.parse("https://my-pc.example.ts.net/?pair=0O1I").code);
    }

    @Test public void nothingUnencryptedLeavesThePhone() {
        assertNull(origin("http://my-pc.example.ts.net"));
        assertNull(origin("http://192.0.2.7:3030"));
        assertEquals("http://10.0.2.2:3991", origin("10.0.2.2:3991"));
    }

    @Test public void refusesWhatIsNoAddress() {
        for (String s : new String[] {"", "  ", "hello there", "https://", "https://user@my-pc.example.ts.net", "mypc", "ftp://my-pc.example.ts.net", "javascript://x.y/"})
            assertNotNull(s, Address.parse(s).problem);
        assertNotNull(Address.parse(null).problem);
    }

    @Test public void onlyPagesOfThatPcCountAsItsOwn() {
        String pc = "https://my-pc.example.ts.net";
        assertTrue(Address.same(pc, "https://my-pc.example.ts.net/api/file?x=1"));
        assertTrue(Address.same(pc, "https://MY-PC.example.ts.net:443/"));
        for (String s : new String[] {"http://my-pc.example.ts.net/", "https://my-pc.example.ts.net.evil.example/", "https://my-pc.example.ts.net@evil.example/", "https://my-pc.example.ts.net:444/", "about:blank", "data:text/html,x", "", null})
            assertFalse(String.valueOf(s), Address.same(pc, s));
        assertFalse(Address.same(null, pc));
    }

    @Test public void knowsTheTailscaleNetwork() {
        assertTrue(Address.needsTailscale("https://my-pc.example.ts.net"));
        assertTrue(Address.needsTailscale("https://100.64.0.9"));
        assertFalse(Address.needsTailscale("https://100.10.0.9"));
        assertFalse(Address.needsTailscale("https://pandesh.example.org"));
    }
}
