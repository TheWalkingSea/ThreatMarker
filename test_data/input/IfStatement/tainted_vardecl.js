var a = 0;

if (tainted) {
    var b = 5;
    a++;
} else {
    var c = 10;
    a--;
}

a;
b;
c;
