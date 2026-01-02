var a = [1, 2, 3];
var b = 0;

for (let c of a) {
    c;
    if (b == 2) {
        continue;
    }
    b++;
}

a;
b;


var c = 0;

for (let d of tainted) {
    d;
    c++;
}

c;