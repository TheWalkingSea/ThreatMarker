var tainted = window;
var c = 2;

switch (tainted) {
    case 1:
    case 2:
        2;
        break;
    case tainted:
        c = 3;
        3;
        break;
    case 4:
        2;
}
c;
