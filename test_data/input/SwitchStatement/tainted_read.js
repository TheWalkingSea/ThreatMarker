var tainted = window;
var c = 1;

switch (tainted) {
    case 1:
        c = 2;
    case 2:
        c;
        break;

        // Doesn't execute
        c;
    case 3:
        c = 3;
        c;
        break;
    case 4:
    case 5:
        c;
}
c;
