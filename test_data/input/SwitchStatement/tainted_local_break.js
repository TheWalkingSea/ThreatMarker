var a = 0;
var b = 0;

switch (tainted) {
    case 1:
        a;
        a++;
        a;
        break;

        b++;
    case 2:
        a;
        break;
}

a;
b;