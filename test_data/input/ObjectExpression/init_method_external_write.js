var counter = 0;

var obj = {
    increment() {
        counter++;
        return counter;
    },
    add(n) {
        counter = counter + n;
        return counter;
    }
};

var result1 = obj.increment();
var result2 = obj.add(5);

result1;
result2;
counter;