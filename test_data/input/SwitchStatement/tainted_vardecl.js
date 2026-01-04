var a = 1;

switch (tainted) {
    case 1:
        var b = 2;
        a = b;
        break;
    case 2:
        var c = 3;
        a = c;
        break;
    default:
        var d = 4;
        a = d;
}

a;
b;
c;
d;