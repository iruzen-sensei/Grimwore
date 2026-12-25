package app.hibiki;

import android.content.ComponentName;
import android.content.pm.PackageManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The launcher icon's variants (Settings, Android only). An Android app cannot make an arbitrary
 * image its icon at runtime - a launcher only ever reads compiled resources - but it CAN ship
 * several and switch which activity-alias carries the launcher intent-filter, which is the same
 * trick Telegram uses for its alternate icons. Each alias points at its own mipmap set; the
 * enabled one is the icon. The switch keeps the process alive (DONT_KILL_APP); launchers pick
 * the change up from the package broadcast, and any that cache it let go on the next launch.
 */
@CapacitorPlugin(name = "HibikiIcon")
public class HibikiIconPlugin extends Plugin {
    /** The aliases in AndroidManifest.xml, each ending in the variant it shows. */
    private static final String[] VARIANTS = {"app.hibiki.IconLogo", "app.hibiki.IconTile", "app.hibiki.IconMono"};

    @PluginMethod
    public void getIcon(PluginCall call) {
        String enabled = null;
        try {
            enabled = enabledVariant();
        } catch (Exception error) {
            call.reject("could not read the icon: " + error.getMessage());
            return;
        }
        if (enabled == null) {
            call.reject("no icon variant is enabled");
            return;
        }
        JSObject out = new JSObject();
        out.put("name", enabled);
        call.resolve(out);
    }

    @PluginMethod
    public void setIcon(PluginCall call) {
        String name = call.getString("name");
        if (name == null) {
            call.reject("name is required");
            return;
        }
        // "logo" -> the app.hibiki.IconLogo alias, and so on for every variant name.
        String target = "app.hibiki.Icon" + Character.toUpperCase(name.charAt(0)) + name.substring(1);
        boolean known = false;
        for (String variant : VARIANTS) if (variant.equals(target)) known = true;
        if (!known) {
            call.reject("unknown icon variant: " + name);
            return;
        }
        PackageManager pm = getContext().getPackageManager();
        try {
            for (String variant : VARIANTS) {
                int state = variant.equals(target)
                    ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                    : PackageManager.COMPONENT_ENABLED_STATE_DISABLED;
                pm.setComponentEnabledSetting(new ComponentName(getContext(), variant), state, PackageManager.DONT_KILL_APP);
            }
        } catch (Exception error) {
            call.reject("could not switch the icon: " + error.getMessage());
            return;
        }
        call.resolve();
    }

    /** Which variant the launcher shows now, as its short name; null when none is on. */
    private String enabledVariant() {
        PackageManager pm = getContext().getPackageManager();
        for (String variant : VARIANTS) {
            if (pm.getComponentEnabledSetting(new ComponentName(getContext(), variant))
                != PackageManager.COMPONENT_ENABLED_STATE_DISABLED) {
                return variant.replaceFirst("^.*Icon", "").toLowerCase();
            }
        }
        return null;
    }
}
