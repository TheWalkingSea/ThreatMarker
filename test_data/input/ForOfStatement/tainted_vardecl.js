var a = 0;

for (var i of tainted) {
    var b = 5;
    a++;
}

a;
b;
i;
