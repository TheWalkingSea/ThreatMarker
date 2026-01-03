var a = [1, 2, 3, 4, 5];
var b = 0;

for (var c of a) {
    c;
    if (c == 3) {
        break;
    }
    b++;
}

a;
b;
