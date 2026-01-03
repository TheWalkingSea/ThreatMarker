var a = 0;
var b = 0;

while (tainted) {
    a;
    a++;
    break;
}

a;
0;


var c = 0;
var d = 0;

while (tainted) {
    c;
    c++;
    continue;
}

c;
0;