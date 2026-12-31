# A stand-in for the desktop's notification service: writes down, one JSON per line, what it is asked to show.
# Runs only on the private bus given in DBUS_SESSION_BUS_ADDRESS (test/todo-reaches-desktop.cdp.mjs).
import json, sys, time
import dbus, dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib
DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus(); I = 'org.freedesktop.Notifications'; out = open(sys.argv[1], 'a', buffering=1)
def log(**k): out.write(json.dumps({'at': time.time(), **k}) + '\n')
class N(dbus.service.Object):
    n = 0
    @dbus.service.method(I, out_signature='as')
    def GetCapabilities(self): return ['body', 'actions', 'persistence']
    @dbus.service.method(I, out_signature='ssss')
    def GetServerInformation(self): return ('fake', 'amelie', '1', '1.2')
    @dbus.service.method(I, in_signature='susssasa{sv}i', out_signature='u')
    def Notify(self, app, rid, icon, title, body, actions, hints, timeout):
        N.n += 1; log(show=N.n, actions=[str(a) for a in actions], title=str(title), body=str(body), urgency=int(hints.get('urgency', -1)), timeout=int(timeout)); return dbus.UInt32(N.n)
    @dbus.service.method(I, in_signature='u')
    def CloseNotification(self, i): log(close=int(i))
    @dbus.service.signal(I, signature='us')
    def ActionInvoked(self, i, key): pass
    @dbus.service.signal(I, signature='uu')
    def NotificationClosed(self, i, why): pass
    @dbus.service.method('test.Fake', in_signature='u')
    def Click(self, i): self.ActionInvoked(i, 'default'); self.NotificationClosed(i, 2)
name = dbus.service.BusName(I, bus, do_not_queue=True); N(bus, '/org/freedesktop/Notifications'); log(ready=True); GLib.MainLoop().run()
