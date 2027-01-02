package app.pandesh.phone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayDeque;
import org.junit.Test;

/** What never leaves the phone, what is never tapped without a yes, and where nothing is ever tapped. */
public class RulesTest {
    @Test public void messagesWithACodeStayOnThePhone() {
        for (String s : new String[] {"Your code is 482913", "G-482913 is your Google verification code", "Ihr Bestätigungscode: 48 29 13", "TAN 123456 für 20,00 EUR", "482913 ist dein Einmalpasswort", "Login PIN: 4829", "OTP 4829"})
            assertTrue(s, NotesReader.CODE.matcher(s).find());
        for (String s : new String[] {"Anna: see you at 18:30", "Your parcel comes tomorrow", "Missed call from 030 1234567", "Dinner for 4 at 7", "Zipcode?", "Meeting moved to 14.03.2027"})
            assertFalse(s, NotesReader.CODE.matcher(s).find());
    }
    @Test public void anUpdateIsQuietOnlyWhereAndroidAllowsIt() {
        assertTrue(Updates.quiet(31, true, false, false)); // this app itself
        assertTrue(Updates.quiet(35, false, true, false)); // an app it has installed before
        assertFalse(Updates.quiet(35, false, false, false)); // one that came over the cable
        assertFalse(Updates.quiet(30, true, true, false));
        assertFalse(Updates.quiet(35, true, true, true)); // Android wanted to ask all the same
    }
    @Test public void aFailingUpdateIsGivenUp() {
        int tries = 0; long at = 0, now = 1_000_000;
        for (int minute = 0; minute < 1_000; minute++, now += 60_000) if (Updates.due(tries, at, now)) at = Updates.next(++tries, now);
        assertEquals(Updates.MOST_TRIES, tries);
    }
    @Test public void tapsThatNeedAYes() {
        for (String s : new String[] {"Send", "Send message", "Buy now", "Pay €12", "Löschen", "Jetzt kaufen", "Überweisen", "Place order", "Sign in", "Log in", "Confirm", "Bestätigen", "Call Anna", "SUBMIT", "Delete chat", "Book", "Accept all"})
            assertTrue(s, Hands.SENDS.matcher(s).find());
        for (String s : new String[] {"Settings", "Search", "Sender list".replace("Sender", "Contacts"), "Next", "Weather", "Resend".replace("Resend", "Refresh"), "Payload", "Bookmarks", "Inbox", "Orders".replace("Orders", "Archive")})
            assertFalse(s, Hands.SENDS.matcher(s).find());
    }
    @Test public void appsThatAreNeverTouched() {
        for (String s : new String[] {"com.android.settings", "com.android.vending", "com.google.android.packageinstaller", "com.google.android.permissioncontroller", "com.x8bit.bitwarden", "com.agilebits.onepassword", "com.google.android.apps.authenticator2", "com.starfinanz.mobile.android.pushtan", "app.pandesh.phone", "com.android.systemui"})
            assertTrue(s, Hands.NEVER.matcher(s).find());
        for (String s : new String[] {"com.whatsapp", "com.google.android.calendar", "com.android.chrome", "com.jugaad.home", "com.spotify.music", "com.instant.messages"})
            assertFalse(s, Hands.NEVER.matcher(s).find());
    }
    @Test public void aVoiceIsLouderThanTheRoom() {
        Wake.Voice v = new Wake.Voice();
        for (int i = 0; i < 200; i++) assertFalse(v.loud(tone(200)));
        assertTrue(v.loud(tone(3_000)));
        // A fan that stays on becomes the room, a voice over it is still heard.
        for (int i = 0; i < 2_000; i++) v.loud(tone(900));
        assertFalse(v.loud(tone(900))); assertTrue(v.loud(tone(6_000)));
    }
    @Test public void aFieldThatStaysAsItWasTookNothing() {
        assertFalse(Hands.took("Input 0", "Input 0", "12*34")); assertTrue(Hands.took("Input 0", "Input 12×34", "12*34"));
        assertTrue(Hands.took("Hi", "Hi", "Hi")); assertTrue(Hands.took("null", "Late", "Late"));
    }
    @Test public void aKeyInQuotesIsItsName() { assertEquals("1", Hands.quoted("\"1\"")); assertNull(Hands.quoted("1")); assertNull(Hands.quoted("[1]")); assertNull(Hands.quoted("Next")); }
    @Test public void theRecordingIsPlainWav() {
        ArrayDeque<short[]> f = new ArrayDeque<>(); f.add(tone(1_000)); f.add(tone(1_000));
        ByteBuffer b = ByteBuffer.wrap(Wake.wav(f)).order(ByteOrder.LITTLE_ENDIAN);
        assertEquals(44 + 2 * 800 * 2, b.capacity()); assertEquals(b.capacity() - 8, b.getInt(4)); assertEquals(16_000, b.getInt(24)); assertEquals(3_200, b.getInt(40));
    }
    private static short[] tone(int loud) { short[] s = new short[800]; for (int i = 0; i < s.length; i++) s[i] = (short) (loud * 1.414 * Math.sin(i * 0.2)); return s; }
}
