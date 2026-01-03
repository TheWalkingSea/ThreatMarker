var a = 0;
var b = 0;

for (var x of tainted) {
    a;
    a++;
    break;

    b++;
}

a;
b;


var c = 0;
var d = 0;

for (var y of tainted2) {
    c;
    c++;
    continue;

    d++;
}

c;
d;
