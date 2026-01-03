var tainted = window;
var c = 1;

switch (tainted) {
    case 1:
        c = 2;
    case 2:
        c;
        break;
    case 3:
        c = 3;
        3;
        break;
    case 4:
    case 5:
        1;
}
c;
