// Load into KWin (loadScript) and start it to print every window's geometry and state to
// the user journal. Useful for debugging a nested or live session:
//   journalctl --user --since '5 seconds ago' -o cat | grep STDUMP
var list = workspace.windowList();
print("STDUMP count=" + list.length);
for (var i = 0; i < list.length; i++) {
    var w = list[i];
    print("STDUMP id=" + w.internalId +
        " cls=" + w.resourceClass +
        " caption=" + w.caption +
        " normal=" + w.normalWindow +
        " special=" + w.specialWindow +
        " geom=" + JSON.stringify(w.frameGeometry) +
        " desktop=" + (w.desktops && w.desktops[0] ? w.desktops[0].id : "?") +
        " active=" + w.active +
        " min=" + w.minimized +
        " max=" + w.maximizeMode +
        " out=" + (w.output ? w.output.name : "null"));
}
