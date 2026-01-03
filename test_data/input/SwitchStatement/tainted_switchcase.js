var tainted = window;
var c = 2;

switch (tainted) {
    case 1:
    case 2:
        c;
        break;

        // Doesn't execute
        c;
    case tainted:
        c = 3;
        c;
        break;
    case 4:
        c;
}
c;
