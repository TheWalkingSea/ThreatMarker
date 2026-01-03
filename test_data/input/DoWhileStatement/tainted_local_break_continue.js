var a = 0;
var b = 0;

do {
    a;
    a++;
    break;

    b++;
} while (tainted);

a;
b;


var c = 0;
var d = 0;

do {
    c;
    c++;
    continue;

    d++;
} while (tainted);

c;
d;
